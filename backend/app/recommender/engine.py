"""Side B similarity engine (see design.md "Side B Engine").

A pure module: it works on already loaded dataset rows, never touches the
network, and never raises for missing data. Candidates are dataset rows, not
playable tracks. Resolving them to playable `Track`s is task 2.3.
"""

from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace

import numpy as np

from app.aggregator.dedup import dedup_key
from app.dataset.index import FeatureIndex
from app.dataset.schema import DatasetRow
from app.models.track import Track
from app.recommender.estimate import (
    STATIC_DANCEABILITY,
    SideAPoint,
    Tier,
    resolve_side_a_track,
)
from app.recommender.explain import explain
from app.recommender.genres import GenreMatch, GenreProfile
from app.recommender.index import VectorIndex, side_a_credit_keys
from app.recommender.language import ANY_LANGUAGE, LanguagePool, LanguageTier
from app.recommender.models import (
    Intent,
    ProfileCounts,
    SideBCandidate,
    SideBReason,
    SideBResult,
)
from app.recommender.quotas import fill_by_quota
from app.recommender.smoothing import smooth_bpm
from app.recommender.vectors import Vector

REASON_INSUFFICIENT_FEATURES = SideBReason.INSUFFICIENT_AUDIO_FEATURES

# The index used when there is no dataset (live-only mode): no rows, so the
# cascade skips the `artist` tier and `default` is `STATIC_PRIOR`. Its default
# danceability is the prior's, so a track's own features (which carry none) are
# imputed the same neutral value.
NO_DATASET_INDEX = VectorIndex([], STATIC_DANCEABILITY)


def catalog_available(vector_index: VectorIndex | None) -> bool:
    """Whether the dataset can be searched: an index with at least one row.

    False for None (unset path, missing file, failed load or failed index
    build) and for an empty index. Side B then runs live-only.
    """
    return vector_index is not None and len(vector_index) > 0

DEFAULT_LIMIT = 20
# Candidate pool size, as a multiple of `limit`.
_POOL_FACTOR = 10
# With genre tiering the pool must reach same-genre rows that are farther away
# in mood space: `max(limit * 20, 300)`, or the whole index when it is smaller.
_GENRE_POOL_FACTOR = 20
_GENRE_POOL_MIN = 300
_MAX_PER_ARTIST = 2
_MAX_PER_ARTIST_DEEP_CUT = 1
# Weight of the popularity penalty in the Deep Cut score. Live Deep Cut picks use
# the same weight with a pool-normalized popularity.
OBSCURITY_WEIGHT = 0.15
_MIN_VALENCE_CONTRAST = 0.3
# Float slack so a contrast of exactly 0.3 (e.g. 0.7 vs 0.4, which is
# 0.29999999999999993 in binary) is not rejected by representation error.
_CONTRAST_EPSILON = 1e-9


def passes_valence_contrast(valence: float, profile_valence: float) -> bool:
    """Whether `valence` is at least 0.3 away from the profile's (Plot Twist)."""
    return abs(valence - profile_valence) >= _MIN_VALENCE_CONTRAST - _CONTRAST_EPSILON


def per_artist_cap(intent: Intent) -> int:
    """Most tracks by one artist on a side: 1 for Deep Cut, else 2."""
    return (
        _MAX_PER_ARTIST_DEEP_CUT
        if intent is Intent.DEEP_CUT_DISCOVERY
        else _MAX_PER_ARTIST
    )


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


def _side_a_genre_profile(points: Sequence[SideAPoint]) -> GenreProfile:
    """Genres of the Side A, each track weighted by its tier.

    `default` tracks contribute no genres. Empty when no track has genres.
    """
    return GenreProfile.from_tracks(
        (p.genres, p.weight) for p in points if p.tier is not Tier.DEFAULT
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


def _query_vector(intent: Intent, profile: _Profile) -> Vector:
    """The vector candidates are compared with: the profile, or its Plot Twist flip."""
    return _plot_twist_target(profile) if intent is Intent.PLOT_TWIST else profile.vector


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
    excluded_artists: frozenset[str],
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
            and not passes_valence_contrast(row.valence, profile.valence)
        ):
            continue
        score = distance
        if intent is Intent.DEEP_CUT_DISCOVERY:
            # Strict: any artist credited on the row that is on Side A excludes it.
            if vector_index.credit_keys_at(position) & excluded_artists:
                continue
            artist = vector_index.artist_key_at(position)
            score += OBSCURITY_WEIGHT * _obscurity_penalty(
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
    taken_before: Mapping[str, int] | None = None,
) -> list[tuple[int, float]]:
    taken: Counter[str] = Counter(taken_before or {})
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


def _match_candidates(
    ranked: Sequence[tuple[int, float]],
    genre_profile: GenreProfile,
    vector_index: VectorIndex,
) -> dict[int, GenreMatch]:
    """Each candidate's genre match (bucket, genre), by row position."""
    return {
        position: genre_profile.match(vector_index.genres_at(position))
        for position, _ in ranked
    }


def _split_tiers(
    ranked: Sequence[tuple[int, float]],
    intent: Intent,
    vector_index: VectorIndex,
    languages: LanguagePool,
) -> dict[LanguageTier, list[tuple[int, float]]]:
    """The ranked pool split by language tier, each part keeping its order.

    Plot Twist then moves the rows whose genres fit none of the selected
    languages (see `LanguagePool.fits_genres`) behind the others in their tier.
    They rank below, they are not dropped.
    """
    parts: dict[LanguageTier, list[tuple[int, float]]] = {t: [] for t in LanguageTier}
    for item in ranked:
        parts[languages.tier(vector_index.language_at(item[0]).language)].append(item)
    if intent is Intent.PLOT_TWIST:
        for tier, part in parts.items():
            part.sort(key=lambda item: not languages.fits_genres(vector_index.genres_at(item[0])))
    return parts


def _select(
    query: Vector,
    intent: Intent,
    profile: _Profile,
    genre_profile: GenreProfile,
    vector_index: VectorIndex,
    excluded_titles: set[tuple[str, str]],
    excluded_artists: frozenset[str],
    limit: int,
    languages: LanguagePool = ANY_LANGUAGE,
) -> tuple[list[SideBCandidate], list[SideBCandidate]]:
    """The picks for Side B and, with a language pool, the `out` tier reserve.

    Without a restricted pool the reserve is empty and the picks are those of the
    intent. With one, the pipeline (quotas, scores, artist caps) runs on the `in`
    tier first, then on the `unknown` tier for the slots that are left (artist
    counts carry over). The `out` tier runs on its own for the reserve.
    """
    total = len(vector_index)
    per_artist = per_artist_cap(intent)
    # Same Vibe and Deep Cut fill by proportional genre quota when the Side A
    # has genres. Plot Twist never tiers: cross-genre jumps are the point.
    tiered = intent is not Intent.PLOT_TWIST and bool(genre_profile)
    if tiered:
        pool = min(total, max(limit * _GENRE_POOL_FACTOR, _GENRE_POOL_MIN))
    else:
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
        matches: dict[int, GenreMatch] = {}
        if tiered:
            matches = _match_candidates(ranked, genre_profile, vector_index)

        def fill(
            part: Sequence[tuple[int, float]],
            want: int,
            taken: Mapping[str, int] | None = None,
        ) -> tuple[list[tuple[int, float]], bool]:
            """(picks, complete): `complete` says the pool cannot change them."""
            if tiered:
                quota = fill_by_quota(
                    part, matches, genre_profile, vector_index, per_artist, want, taken
                )
                # Exclusions, artist caps and the Plot Twist contrast filter can
                # starve a small pool: the caller widens it once. Quotas widen it
                # too unless every genre filled its own quota: a redistributed,
                # `related` or `other` pick is only valid once every row of the
                # Side A genres has been seen, which needs the whole index.
                return quota.picked, quota.exact
            got = _cap_per_artist(part, per_artist, want, vector_index, taken)
            # The filter is never relaxed, so the result may still be shorter
            # than `want`.
            return got, len(got) >= want

        reserve_picks: list[tuple[int, float]] = []
        if not languages.restricted:
            picked, complete = fill(ranked, limit)
        else:
            parts = _split_tiers(ranked, intent, vector_index, languages)
            picked, complete = fill(parts[LanguageTier.IN], limit)
            taken: Counter[str] = Counter(vector_index.artist_key_at(p) for p, _ in picked)
            if len(picked) < limit:
                more, _ = fill(parts[LanguageTier.UNKNOWN], limit - len(picked), taken)
                picked = [*picked, *more]
                taken.update(vector_index.artist_key_at(p) for p, _ in more)
            reserve_picks, _ = fill(parts[LanguageTier.OUT], limit, taken)
        if complete or pool >= total:
            rows = vector_index.rows

            def candidates(items: Sequence[tuple[int, float]]) -> list[SideBCandidate]:
                return [
                    SideBCandidate(
                        row=rows[position],
                        score=score,
                        match=_match_for(
                            intent, position, matches, genre_profile, vector_index
                        ),
                        language=vector_index.language_at(position).language,
                    )
                    for position, score in items
                ]

            return candidates(picked), candidates(reserve_picks)
        pool = total


def _match_for(
    intent: Intent,
    position: int,
    matches: dict[int, GenreMatch],
    genre_profile: GenreProfile,
    vector_index: VectorIndex,
) -> GenreMatch | None:
    """The genre match a note may use, or None without a genre profile."""
    if not genre_profile:
        return None
    if intent is Intent.PLOT_TWIST:
        return genre_profile.twist_match(vector_index.genres_at(position))
    return matches[position]


def recommend_side_b(
    side_a: Sequence[Track],
    intent: Intent,
    vector_index: VectorIndex | None,
    feature_index: FeatureIndex | None,
    limit: int = DEFAULT_LIMIT,
    smooth: bool = True,
    languages: LanguagePool = ANY_LANGUAGE,
) -> SideBResult:
    """Pick up to `limit` dataset rows for Side B. Never raises for missing data.

    Every Side A track gets features: its own, a dataset match, or an estimate
    (see `app.recommender.estimate`), so a profile exists whatever the tracks
    are. The result is empty with a `reason` only when no Side A track is usable
    (`insufficient_audio_features`). Every result reports `counts`.

    Without a dataset (`vector_index` None or empty, see `catalog_available`)
    the profile is still built, with the cascade minus the dataset tiers: `exact`
    is a track's own `audio_features`, `artist` never matches, `genre` uses the
    tags and `default` is `STATIC_PRIOR`. The result has a profile, counts and
    genre profile but no entries (there are no dataset candidates), and no
    `reason`: the caller sources the tracks live.

    Same Vibe and Deep Cut fill by proportional genre quota when the Side A has
    genres (see `app.recommender.quotas`): each Side A genre takes its share of
    `limit` by the intent's score, unused slots go to the other Side A genres,
    then `related`, then `other`. Plot Twist ignores genre.

    With `smooth=False` the entries stay in selection order (the Side A genres
    merged in proportion to their picks, each by score, then `related`, then
    `other`) and carry no note, because a note depends on the final order. The caller then orders them and builds the notes with
    `explain`. `SideBResult.last_tempo` is the tempo smoothing starts from.

    With a restricted `languages` pool the entries are the `in` tier first, then
    the `unknown` one, and `SideBResult.reserve` holds the `out` tier (see
    `_select`). Without one nothing changes and the reserve is empty.
    """
    intent = Intent(intent)
    catalog = catalog_available(vector_index)
    if vector_index is None or not catalog:
        # Live-only: nothing of the dataset is used, not even a feature index.
        vector_index = NO_DATASET_INDEX
        feature_index = None
    points, counts = _side_a_points(side_a, vector_index, feature_index)
    profile = _side_a_profile(points, vector_index.default_danceability)
    genre_profile = _side_a_genre_profile(points)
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
            genre_profile=genre_profile,
            query_vector=_query_vector(intent, profile),
        )
    if not catalog:
        return SideBResult(
            intent=intent,
            profile=profile.as_dict(),
            counts=counts,
            last_tempo=profile.last_tempo,
            genre_profile=genre_profile,
            query_vector=_query_vector(intent, profile),
        )

    excluded_titles = {
        key for t in side_a if _usable(key := dedup_key(t.artist, t.title))
    }
    excluded_artists = side_a_credit_keys(t.artist for t in side_a)
    query = _query_vector(intent, profile)
    selection, reserve = _select(
        query,
        intent,
        profile,
        genre_profile,
        vector_index,
        excluded_titles,
        excluded_artists,
        limit,
        languages,
    )
    # Smoothing only reorders the selection. Notes come last because the
    # transition suffix depends on the final order.
    summary = profile.as_dict()
    if not smooth:
        return SideBResult(
            intent=intent,
            entries=selection,
            profile=summary,
            counts=counts,
            last_tempo=profile.last_tempo,
            genre_profile=genre_profile,
            query_vector=query,
            reserve=reserve,
        )
    ordered = smooth_bpm(selection, profile.last_tempo)
    entries: list[SideBCandidate] = []
    previous_tempo: float | None = None
    for candidate in ordered:
        note = explain(intent, candidate.row, summary, previous_tempo, candidate.match)
        entries.append(replace(candidate, explainability_note=note))
        previous_tempo = candidate.row.tempo
    return SideBResult(
        intent=intent,
        entries=entries,
        profile=summary,
        counts=counts,
        last_tempo=profile.last_tempo,
        genre_profile=genre_profile,
        query_vector=query,
        reserve=reserve,
    )
