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
from app.recommender.explain import explain
from app.recommender.index import VectorIndex, artist_key
from app.recommender.models import Intent, SideBCandidate, SideBReason, SideBResult
from app.recommender.smoothing import smooth_bpm
from app.recommender.vectors import (
    Vector,
    make_vector,
)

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
    # Tempo of the last Side A track that has features.
    last_tempo: float

    def as_dict(self) -> dict[str, float]:
        return {"energy": self.energy, "valence": self.valence, "tempo": self.tempo}


@dataclass(frozen=True)
class _Point:
    """Features of one matched Side A track."""

    energy: float
    valence: float
    tempo: float
    # None when the dataset has no danceability for the track.
    danceability: float | None


def _usable(key: tuple[str, str]) -> bool:
    return bool(key[0]) and bool(key[1])


def _side_a_points(
    side_a: Sequence[Track], feature_index: FeatureIndex | None
) -> tuple[list[_Point], int]:
    """The Side A tracks that have features, and how many do not.

    Features come from the track itself, or else from the dataset lookup.
    `len(points) + ignored == len(side_a)`.
    """
    points: list[_Point] = []
    ignored = 0
    for track in side_a:
        row = feature_index.lookup(track.artist, track.title) if feature_index else None
        features = track.audio_features
        if features is not None:
            energy, valence, tempo = features.energy, features.valence, features.tempo
        elif row is not None:
            energy, valence, tempo = row.energy, row.valence, row.tempo
        else:
            ignored += 1
            continue
        danceability = row.danceability if row is not None else None
        points.append(_Point(energy, valence, tempo, danceability))
    return points, ignored


def _side_a_profile(
    points: Sequence[_Point], default_danceability: float
) -> _Profile | None:
    """Mean of the Side A feature vectors, or None when there are no points."""
    if not points:
        return None
    vectors = [
        make_vector(
            p.energy,
            p.valence,
            p.tempo,
            default_danceability if p.danceability is None else p.danceability,
        )
        for p in points
    ]
    tempos = [p.tempo for p in points]
    return _Profile(
        vector=np.mean(np.stack(vectors), axis=0, dtype=np.float32),
        energy=float(np.mean([p.energy for p in points])),
        valence=float(np.mean([p.valence for p in points])),
        tempo=float(np.mean(tempos)),
        last_tempo=tempos[-1],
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

    Returns an empty result with a `reason` when there is no dataset or no
    Side A track has audio features. Every result reports `matched_side_a` and
    `ignored_side_a`. Without a dataset only a track's own features count.

    With `smooth=False` the entries stay in score order (best first) and carry
    no note, because a note depends on the final order. The caller then orders
    them and builds the notes with `explain`. `SideBResult.last_tempo` is the
    tempo smoothing starts from.
    """
    intent = Intent(intent)
    no_dataset = vector_index is None or len(vector_index) == 0
    # Counted before the dataset check, so every reason carries them. Without
    # a dataset there is no lookup: only the tracks' own features count.
    points, ignored = _side_a_points(side_a, None if no_dataset else feature_index)
    matched = len(points)
    if vector_index is None or no_dataset:
        return SideBResult(
            intent=intent,
            reason=REASON_NO_DATASET,
            matched_side_a=matched,
            ignored_side_a=ignored,
        )
    profile = _side_a_profile(points, vector_index.default_danceability)
    if profile is None:
        return SideBResult(
            intent=intent,
            reason=REASON_INSUFFICIENT_FEATURES,
            matched_side_a=matched,
            ignored_side_a=ignored,
        )
    if limit <= 0:
        return SideBResult(
            intent=intent,
            profile=profile.as_dict(),
            matched_side_a=matched,
            ignored_side_a=ignored,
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
            matched_side_a=matched,
            ignored_side_a=ignored,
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
        matched_side_a=matched,
        ignored_side_a=ignored,
        last_tempo=profile.last_tempo,
    )
