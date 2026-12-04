"""Side B similarity engine (see design.md "Side B Engine").

A pure module: it works on already loaded dataset rows, never touches the
network, and never raises for missing data. Candidates are dataset rows, not
playable tracks. Resolving them to playable `Track`s is task 2.3.
"""

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, replace

import numpy as np

from app.aggregator.dedup import dedup_key
from app.dataset.index import FeatureIndex
from app.dataset.schema import DatasetRow
from app.models.track import Track
from app.recommender.estimate import (
    SideAPoint,
    Tier,
    exact_point,
    resolve_side_a_track,
)
from app.recommender.explain import explain
from app.recommender.index import VectorIndex, artist_key
from app.recommender.models import (
    Intent,
    ProfileCounts,
    SideBCandidate,
    SideBReason,
    SideBResult,
)
from app.recommender.smoothing import smooth_bpm
from app.recommender.vectors import Vector

REASON_INSUFFICIENT_FEATURES = SideBReason.INSUFFICIENT_AUDIO_FEATURES
REASON_NO_DATASET = SideBReason.DATASET_UNAVAILABLE

DEFAULT_LIMIT = 20
# Candidate pool size, as a multiple of `limit`.
_POOL_FACTOR = 10
_MAX_PER_ARTIST = 2
_MAX_PER_ARTIST_DEEP_CUT = 1
_OBSCURITY_WEIGHT = 0.15
_MIN_VALENCE_CONTRAST = 0.3
# Float slack so a contrast of exactly 0.3 (e.g. 0.7 vs 0.4, which is
# 0.29999999999999993 in binary) is not rejected by representation error.
_CONTRAST_EPSILON = 1e-9


@dataclass(frozen=True)
class _Profile:
    vector: Vector
    energy: float
    valence: float
    tempo: float
    # Tempo of the last Side A track that contributes to the profile. It may
    # be an estimate.
    last_tempo: float

    def as_dict(self) -> dict[str, float]:
        return {"energy": self.energy, "valence": self.valence, "tempo": self.tempo}


def _usable(key: tuple[str, str]) -> bool:
    return bool(key[0]) and bool(key[1])


def _side_a_points(
    side_a: Sequence[Track],
    vector_index: VectorIndex,
    feature_index: FeatureIndex | None,
) -> tuple[list[SideAPoint], ProfileCounts]:
    """Features of each Side A track (the cascade), and the counts by tier.

    A track is `ignored` only when it cannot be used at all, so
    `len(points) + counts.ignored == len(side_a)`.
    """
    points: list[SideAPoint] = []
    tiers: Counter[Tier] = Counter()
    ignored = 0
    for track in side_a:
        resolved = resolve_side_a_track(track, feature_index, vector_index)
        if resolved is None:
            ignored += 1
            continue
        points.append(resolved)
        tiers[resolved.tier] += 1
    counts = ProfileCounts(
        exact=tiers[Tier.EXACT],
        artist=tiers[Tier.ARTIST],
        genre=tiers[Tier.GENRE],
        default=tiers[Tier.DEFAULT],
        ignored=ignored,
    )
    return points, counts


def _own_feature_counts(side_a: Sequence[Track]) -> ProfileCounts:
    """Counts without a dataset: only a track's own features count (exact)."""
    exact = sum(1 for t in side_a if exact_point(t, None) is not None)
    return ProfileCounts(exact=exact, ignored=len(side_a) - exact)


def _side_a_profile(
    points: Sequence[SideAPoint], default_danceability: float
) -> _Profile | None:
    """Weighted mean of the Side A feature vectors, or None without points.

    Each track weighs `TIER_WEIGHTS[tier]`. A track that fell back to the
    dataset centroid carries no information about this Side A, so it only
    counts when nothing better exists: as soon as one track has an exact,
    artist or genre tier, `default` tracks contribute nothing (otherwise they
    would pull the profile toward the dataset average). When every track is
    `default`, the profile is the centroid.
    """
    informative = [p for p in points if p.tier is not Tier.DEFAULT]
    used = informative or list(points)
    if not used:
        return None
    weights = np.array([p.weight for p in used], dtype=np.float64)
    vectors = np.stack([p.point.vector(default_danceability) for p in used])

    def mean(values: Sequence[float]) -> float:
        return float(np.average(values, weights=weights))

    return _Profile(
        vector=np.average(vectors, axis=0, weights=weights).astype(np.float32),
        energy=mean([p.point.energy for p in used]),
        valence=mean([p.point.valence for p in used]),
        tempo=mean([p.point.tempo for p in used]),
        last_tempo=used[-1].point.tempo,
    )


def _plot_twist_target(profile: _Profile) -> Vector:
    """Profile with the valence flipped, at least 0.3 away from the original."""
    valence = profile.valence
    flipped = 1.0 - valence
    if abs(flipped - valence) < _MIN_VALENCE_CONTRAST:
        # At exactly 0.5 the flip is a tie: push up (to 0.8), never down.
        direction = -1.0 if flipped < valence else 1.0
        flipped = valence + direction * _MIN_VALENCE_CONTRAST
    target = profile.vector.copy()
    target[1] = min(1.0, max(0.0, flipped))
    return target


def _obscurity_penalty(row: DatasetRow, artist_rows: int, max_rows: int) -> float:
    """0..1, higher for more popular or more prolific artists."""
    if row.popularity is not None:
        return row.popularity / 100
    return artist_rows / max_rows


def _rank(
    hits: Sequence[tuple[int, float]],
    intent: Intent,
    profile: _Profile,
    vector_index: VectorIndex,
    excluded_titles: set[tuple[str, str]],
    excluded_artists: set[str],
) -> list[tuple[int, float]]:
    """Filter and score the pool as (row position, score), best first.

    Ties break by `dataset_id`.
    """
    rows = vector_index.rows
    max_count = vector_index.max_artist_count
    scored: list[tuple[int, float]] = []
    for position, distance in hits:
        row = rows[position]
        if vector_index.dedup_key_at(position) in excluded_titles:
            continue
        if (
            intent is Intent.PLOT_TWIST
            and abs(row.valence - profile.valence)
            < _MIN_VALENCE_CONTRAST - _CONTRAST_EPSILON
        ):
            continue
        score = distance
        if intent is Intent.DEEP_CUT_DISCOVERY:
            artist = vector_index.artist_key_at(position)
            if artist in excluded_artists:
                continue
            score += _OBSCURITY_WEIGHT * _obscurity_penalty(
                row, vector_index.artist_count(artist), max_count
            )
        scored.append((position, score))
    scored.sort(key=lambda item: (item[1], rows[item[0]].dataset_id))
    return scored


def _cap_per_artist(
    ranked: Sequence[tuple[int, float]],
    per_artist: int,
    limit: int,
    vector_index: VectorIndex,
) -> list[tuple[int, float]]:
    taken: Counter[str] = Counter()
    picked: list[tuple[int, float]] = []
    for position, score in ranked:
        artist = vector_index.artist_key_at(position)
        if taken[artist] >= per_artist:
            continue
        taken[artist] += 1
        picked.append((position, score))
        if len(picked) >= limit:
            break
    return picked


def _select(
    query: Vector,
    intent: Intent,
    profile: _Profile,
    vector_index: VectorIndex,
    excluded_titles: set[tuple[str, str]],
    excluded_artists: set[str],
    limit: int,
) -> list[tuple[DatasetRow, float]]:
    total = len(vector_index)
    per_artist = (
        _MAX_PER_ARTIST_DEEP_CUT
        if intent is Intent.DEEP_CUT_DISCOVERY
        else _MAX_PER_ARTIST
    )
    pool = min(total, limit * _POOL_FACTOR)
    while True:
        ranked = _rank(
            vector_index.search_positions(query, pool),
            intent,
            profile,
            vector_index,
            excluded_titles,
            excluded_artists,
        )
        picked = _cap_per_artist(ranked, per_artist, limit, vector_index)
        # Exclusions, artist caps and the Plot Twist contrast filter can
        # starve a small pool: widen it once. The filter is never relaxed, so
        # the result may still be shorter than `limit`.
        if len(picked) >= limit or pool >= total:
            rows = vector_index.rows
            return [(rows[position], score) for position, score in picked]
        pool = total


def recommend_side_b(
    side_a: Sequence[Track],
    intent: Intent,
    vector_index: VectorIndex | None,
    feature_index: FeatureIndex | None,
    limit: int = DEFAULT_LIMIT,
    smooth: bool = True,
) -> SideBResult:
    """Pick up to `limit` dataset rows for Side B. Never raises for missing data.

    Every Side A track gets features: its own, a dataset match, or an estimate
    (see `app.recommender.estimate`), so a profile exists whatever the tracks
    are. The result is empty with a `reason` only when there is no dataset
    (`dataset_unavailable`; nothing to estimate from and no candidates) or when
    no Side A track is usable (`insufficient_audio_features`). Every result
    reports `counts`; without a dataset only a track's own features count.

    With `smooth=False` the entries stay in score order (best first) and carry
    no note, because a note depends on the final order. The caller then orders
    them and builds the notes with `explain`. `SideBResult.last_tempo` is the
    tempo smoothing starts from.
    """
    intent = Intent(intent)
    # Counted before the dataset check, so every reason carries them.
    if vector_index is None or len(vector_index) == 0:
        return SideBResult(
            intent=intent,
            reason=REASON_NO_DATASET,
            counts=_own_feature_counts(side_a),
        )
    points, counts = _side_a_points(side_a, vector_index, feature_index)
    profile = _side_a_profile(points, vector_index.default_danceability)
    if profile is None:
        return SideBResult(
            intent=intent, reason=REASON_INSUFFICIENT_FEATURES, counts=counts
        )
    if limit <= 0:
        return SideBResult(
            intent=intent,
            profile=profile.as_dict(),
            counts=counts,
            last_tempo=profile.last_tempo,
        )

    excluded_titles = {
        key for t in side_a if _usable(key := dedup_key(t.artist, t.title))
    }
    excluded_artists = {artist_key(t.artist) for t in side_a}
    query = (
        _plot_twist_target(profile)
        if intent is Intent.PLOT_TWIST
        else profile.vector
    )
    picked = _select(
        query, intent, profile, vector_index, excluded_titles, excluded_artists, limit
    )
    # Smoothing only reorders the selection. Notes come last because the
    # transition suffix depends on the final order.
    selection = [SideBCandidate(row=row, score=score) for row, score in picked]
    summary = profile.as_dict()
    if not smooth:
        return SideBResult(
            intent=intent,
            entries=selection,
            profile=summary,
            counts=counts,
            last_tempo=profile.last_tempo,
        )
    ordered = smooth_bpm(selection, profile.last_tempo)
    entries: list[SideBCandidate] = []
    previous_tempo: float | None = None
    for candidate in ordered:
        note = explain(intent, candidate.row, summary, previous_tempo)
        entries.append(replace(candidate, explainability_note=note))
        previous_tempo = candidate.row.tempo
    return SideBResult(
        intent=intent,
        entries=entries,
        profile=summary,
        counts=counts,
        last_tempo=profile.last_tempo,
    )
