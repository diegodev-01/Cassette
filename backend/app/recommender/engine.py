"""Side B similarity engine (see design.md "Side B Engine").

A pure module: it works on already loaded dataset rows, never touches the
network, and never raises for missing data. Candidates are dataset rows, not
playable tracks. Resolving them to playable `Track`s is task 2.3.
"""

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field
from enum import StrEnum

import numpy as np

from app.aggregator.dedup import dedup_key
from app.dataset.index import FeatureIndex
from app.dataset.schema import DatasetRow
from app.models.track import Track
from app.recommender.index import VectorIndex
from app.recommender.vectors import (
    Vector,
    make_vector,
)

REASON_INSUFFICIENT_FEATURES = "insufficient_audio_features"
REASON_NO_DATASET = "dataset_unavailable"

DEFAULT_LIMIT = 20
# Candidate pool size, as a multiple of `limit`.
_POOL_FACTOR = 10
_MAX_PER_ARTIST = 2
_MAX_PER_ARTIST_DEEP_CUT = 1
_OBSCURITY_WEIGHT = 0.15
_MIN_VALENCE_CONTRAST = 0.3


class Intent(StrEnum):
    SAME_VIBE = "SAME_VIBE"
    DEEP_CUT_DISCOVERY = "DEEP_CUT_DISCOVERY"
    PLOT_TWIST = "PLOT_TWIST"


@dataclass(frozen=True)
class SideBCandidate:
    """A dataset row picked for Side B. Not the public API contract."""

    row: DatasetRow
    score: float
    explainability_note: str = ""


@dataclass(frozen=True)
class SideBResult:
    """Engine output. Not the public API contract."""

    intent: Intent
    entries: list[SideBCandidate] = field(default_factory=list)
    reason: str | None = None
    # Mean `{energy, valence, tempo}` of the Side A tracks that have features.
    profile: dict[str, float] | None = None
    # Side A tracks left out of the profile because they have no features.
    ignored_side_a: int = 0


@dataclass(frozen=True)
class _Profile:
    vector: Vector
    energy: float
    valence: float
    tempo: float
    # Tempo of the last Side A track that has features.
    last_tempo: float
    ignored: int

    def as_dict(self) -> dict[str, float]:
        return {"energy": self.energy, "valence": self.valence, "tempo": self.tempo}


def _artist_key(artist: str) -> str:
    """Normalized artist name (same normalization as `dedup_key`)."""
    return dedup_key(artist, "")[0] or artist.casefold()


def _usable(key: tuple[str, str]) -> bool:
    return bool(key[0]) and bool(key[1])


def _side_a_profile(
    side_a: Sequence[Track],
    vector_index: VectorIndex,
    feature_index: FeatureIndex | None,
) -> _Profile | None:
    """Mean of the Side A feature vectors, or None when no track has features."""
    default_danceability = vector_index.default_danceability
    vectors: list[Vector] = []
    tempos: list[float] = []
    energies: list[float] = []
    valences: list[float] = []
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
        danceability = (
            row.danceability
            if row is not None and row.danceability is not None
            else default_danceability
        )
        vectors.append(make_vector(energy, valence, tempo, danceability))
        energies.append(energy)
        valences.append(valence)
        tempos.append(tempo)
    if not vectors:
        return None
    return _Profile(
        vector=np.mean(np.stack(vectors), axis=0, dtype=np.float32),
        energy=float(np.mean(energies)),
        valence=float(np.mean(valences)),
        tempo=float(np.mean(tempos)),
        last_tempo=tempos[-1],
        ignored=ignored,
    )


def _plot_twist_target(profile: _Profile) -> Vector:
    """Profile with the valence flipped, at least 0.3 away from the original."""
    valence = float(profile.vector[1])
    flipped = 1.0 - valence
    if abs(flipped - valence) < _MIN_VALENCE_CONTRAST:
        direction = -1.0 if flipped < valence else 1.0
        flipped = valence + direction * _MIN_VALENCE_CONTRAST
    target = profile.vector.copy()
    target[1] = min(1.0, max(0.0, flipped))
    return target


def _obscurity_penalty(
    row: DatasetRow, artist_counts: Counter[str], max_count: int
) -> float:
    """0..1, higher for more popular or more prolific artists."""
    if row.popularity is not None:
        return row.popularity / 100
    return artist_counts[_artist_key(row.artist)] / max_count


def _rank(
    hits: Sequence[tuple[DatasetRow, float]],
    intent: Intent,
    vector_index: VectorIndex,
    excluded_titles: set[tuple[str, str]],
    excluded_artists: set[str],
) -> list[tuple[DatasetRow, float]]:
    """Filter and score the pool, best first. Ties break by `dataset_id`."""
    scored: list[tuple[DatasetRow, float]] = []
    artist_counts: Counter[str] = Counter()
    max_count = 1
    if intent is Intent.DEEP_CUT_DISCOVERY:
        artist_counts = Counter(_artist_key(r.artist) for r in vector_index.rows)
        max_count = max(artist_counts.values(), default=1)
    for row, distance in hits:
        if dedup_key(row.artist, row.title) in excluded_titles:
            continue
        score = distance
        if intent is Intent.DEEP_CUT_DISCOVERY:
            if _artist_key(row.artist) in excluded_artists:
                continue
            score += _OBSCURITY_WEIGHT * _obscurity_penalty(
                row, artist_counts, max_count
            )
        scored.append((row, score))
    scored.sort(key=lambda item: (item[1], item[0].dataset_id))
    return scored


def _cap_per_artist(
    ranked: Sequence[tuple[DatasetRow, float]], per_artist: int, limit: int
) -> list[tuple[DatasetRow, float]]:
    taken: Counter[str] = Counter()
    picked: list[tuple[DatasetRow, float]] = []
    for row, score in ranked:
        artist = _artist_key(row.artist)
        if taken[artist] >= per_artist:
            continue
        taken[artist] += 1
        picked.append((row, score))
        if len(picked) >= limit:
            break
    return picked


def _select(
    query: Vector,
    intent: Intent,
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
            vector_index.search(query, pool),
            intent,
            vector_index,
            excluded_titles,
            excluded_artists,
        )
        picked = _cap_per_artist(ranked, per_artist, limit)
        # Exclusions and artist caps can starve a small pool: widen it once.
        if len(picked) >= limit or pool >= total:
            return picked
        pool = total


def recommend_side_b(
    side_a: Sequence[Track],
    intent: Intent,
    vector_index: VectorIndex | None,
    feature_index: FeatureIndex | None,
    limit: int = DEFAULT_LIMIT,
) -> SideBResult:
    """Pick up to `limit` dataset rows for Side B. Never raises for missing data.

    Returns an empty result with a `reason` when there is no dataset or no
    Side A track has audio features.
    """
    intent = Intent(intent)
    if vector_index is None or len(vector_index) == 0:
        return SideBResult(intent=intent, reason=REASON_NO_DATASET)
    profile = _side_a_profile(side_a, vector_index, feature_index)
    if profile is None:
        return SideBResult(
            intent=intent,
            reason=REASON_INSUFFICIENT_FEATURES,
            ignored_side_a=len(side_a),
        )
    if limit <= 0:
        return SideBResult(
            intent=intent, profile=profile.as_dict(), ignored_side_a=profile.ignored
        )

    excluded_titles = {
        key for t in side_a if _usable(key := dedup_key(t.artist, t.title))
    }
    excluded_artists = {_artist_key(t.artist) for t in side_a}
    query = (
        _plot_twist_target(profile)
        if intent is Intent.PLOT_TWIST
        else profile.vector
    )
    picked = _select(
        query, intent, vector_index, excluded_titles, excluded_artists, limit
    )
    return SideBResult(
        intent=intent,
        entries=[SideBCandidate(row=row, score=score) for row, score in picked],
        profile=profile.as_dict(),
        ignored_side_a=profile.ignored,
    )
