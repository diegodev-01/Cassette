"""Features of a Side A track, with estimates for tracks not in the dataset.

Side B must work whatever songs are on Side A, so each track is resolved with
a cascade. The first tier that succeeds wins:

1. `exact`: the track's own `audio_features`, or a dataset match by
   `dedup_key`.
2. `artist`: the dataset has rows by the same normalized artist. Use their mean.
3. `genre`: the tags map to genres (`GENRE_ALIASES`) or moods. Build the
   features with the shared heuristics (`app.dataset.heuristics`).
4. `default`: the dataset centroid, or `STATIC_PRIOR` when there is no dataset.

Everything here works on data the backend already has: the `Track` fields and
the loaded dataset. It makes no network call.

Without a dataset (live-only mode) the same cascade runs on an empty
`VectorIndex`: `artist` never matches, `exact` is only a track's own
`audio_features`, `genre` is unchanged (it needs no dataset) and `default` is
`STATIC_PRIOR`.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum

from app.dataset.heuristics import (
    DEFAULT_PRIOR,
    GENRE_PRIORS,
    GenrePrior,
    base_danceability,
    base_energy,
    base_valence,
    canonical_genres,
    clip01,
    genres_for_tag,
    is_known_mood,
    mood_deltas,
    mood_key,
)
from app.dataset.index import FeatureIndex
from app.models.track import Track
from app.recommender.credits import first_artist
from app.recommender.index import VectorIndex, artist_key
from app.recommender.vectors import FeaturePoint, row_point


class Tier(StrEnum):
    EXACT = "exact"
    ARTIST = "artist"
    GENRE = "genre"
    DEFAULT = "default"


# Weight of a track in the Side A profile, by how its features were obtained.
EXACT_WEIGHT = 1.0
ARTIST_WEIGHT = 0.75
GENRE_WEIGHT = 0.5
DEFAULT_WEIGHT = 0.25

TIER_WEIGHTS: dict[Tier, float] = {
    Tier.EXACT: EXACT_WEIGHT,
    Tier.ARTIST: ARTIST_WEIGHT,
    Tier.GENRE: GENRE_WEIGHT,
    Tier.DEFAULT: DEFAULT_WEIGHT,
}


def _mean_prior(field: str) -> float:
    priors = GENRE_PRIORS.values()
    return math.fsum(getattr(p, field) for p in priors) / len(priors)


def _static_prior() -> FeaturePoint:
    """Mean of `GENRE_PRIORS` over (energy, valence, danceability, typical tempo).

    Computed with `math.fsum` over the dict in its fixed order, so the value is
    the same on every run. With the current 14 genres it is energy 0.5507,
    valence 0.505, danceability 0.5464 and tempo 108.14 BPM.
    """
    return FeaturePoint(
        energy=_mean_prior("energy"),
        valence=_mean_prior("valence"),
        tempo=_mean_prior("tempo"),
        danceability=_mean_prior("danceability"),
    )


# The `default` tier without a dataset: a neutral point (the mean of the genre
# priors) that stands in for the dataset centroid. As with the centroid, a
# `default` track only counts when no better tier exists (see
# `engine._side_a_profile`).
STATIC_PRIOR: FeaturePoint = _static_prior()
# Its danceability, also the value imputed for a missing one without a dataset.
STATIC_DANCEABILITY: float = _mean_prior("danceability")


@dataclass(frozen=True)
class SideAPoint:
    """Features of one Side A track and the tier they came from.

    `genres` are the canonical genres the track adds to the Side A genre
    profile, by tier (see `side_a_genres`). Empty for `default`.
    """

    point: FeaturePoint
    tier: Tier
    genres: frozenset[str] = frozenset()

    @property
    def weight(self) -> float:
        return TIER_WEIGHTS[self.tier]


def _is_blank(text: str) -> bool:
    return not text.strip()


def matched_artist_key(artist: str, vector_index: VectorIndex) -> str | None:
    """Normalized key of the dataset artist `artist` refers to, or None.

    The full normalized artist is tried first, then the first artist of a
    multi-artist string.
    """
    if _is_blank(artist):
        return None
    key = artist_key(artist)
    if vector_index.artist_point(key) is not None:
        return key
    first = first_artist(artist)
    if not first or first == artist.strip():
        return None
    key = artist_key(first)
    return key if vector_index.artist_point(key) is not None else None


def artist_estimate(artist: str, vector_index: VectorIndex) -> FeaturePoint | None:
    """Mean features of the dataset rows by `artist`, or None."""
    key = matched_artist_key(artist, vector_index)
    return None if key is None else vector_index.artist_point(key)


def genre_estimate(tags: Sequence[str], tempo: float | None = None) -> FeaturePoint | None:
    """Features built from genre and mood tags, or None when no tag matches.

    The priors of the matched genres are averaged. Mood deltas (the mean over
    the mood tags) are added. The tempo is the genre's typical BPM, since a
    Side A `Track` has none, unless the caller knows a measured `tempo`: it then
    replaces the typical one in the tempo terms and in the result. No jitter,
    so the result is a pure function of the arguments. With only mood tags the
    neutral default prior is used.
    """
    genres: list[str] = []
    moods: list[str] = []
    for tag in tags:
        for genre in genres_for_tag(tag):
            if genre not in genres:
                genres.append(genre)
        mood = mood_key(tag)
        if is_known_mood(mood) and mood not in moods:
            moods.append(mood)
    if not genres and not moods:
        return None

    priors = [GENRE_PRIORS[g] for g in genres] or [DEFAULT_PRIOR]
    count = len(priors)
    prior = GenrePrior(
        energy=sum(p.energy for p in priors) / count,
        valence=sum(p.valence for p in priors) / count,
        danceability=sum(p.danceability for p in priors) / count,
        tempo=tempo if tempo is not None else sum(p.tempo for p in priors) / count,
    )
    deltas = [mood_deltas(m) for m in moods]
    energy_delta = sum(d[0] for d in deltas) / len(deltas) if deltas else 0.0
    valence_delta = sum(d[1] for d in deltas) / len(deltas) if deltas else 0.0
    return FeaturePoint(
        energy=clip01(base_energy(prior, prior.tempo, mood_delta=energy_delta)),
        valence=clip01(base_valence(prior, prior.tempo, mood_delta=valence_delta)),
        tempo=prior.tempo,
        danceability=clip01(base_danceability(prior, prior.tempo)),
    )


def exact_point(track: Track, feature_index: FeatureIndex | None) -> FeaturePoint | None:
    """The track's own features, or its dataset row's, or None.

    `danceability` comes from the dataset row when there is one.
    """
    row = feature_index.lookup(track.artist, track.title) if feature_index else None
    features = track.audio_features
    danceability = row.danceability if row is not None else None
    if features is not None:
        return FeaturePoint(
            features.energy, features.valence, features.tempo, danceability
        )
    if row is not None:
        return row_point(row)
    return None


def side_a_genres(
    track: Track,
    tier: Tier,
    feature_index: FeatureIndex | None,
    vector_index: VectorIndex,
) -> frozenset[str]:
    """Canonical genres a Side A track adds to the genre profile, by tier.

    * `exact`: the track's own tags plus the tags of its matched dataset row.
    * `artist`: the union of the tags of that artist's dataset rows.
    * `genre`: the track's tags.
    * `default`: none, the track carries no information about this Side A.
    """
    if tier is Tier.EXACT:
        genres = canonical_genres(track.tags)
        row = feature_index.lookup(track.artist, track.title) if feature_index else None
        if row is not None:
            genres |= canonical_genres(row.tags)
        return frozenset(genres)
    if tier is Tier.ARTIST:
        key = matched_artist_key(track.artist, vector_index)
        return vector_index.artist_genres(key) if key is not None else frozenset()
    if tier is Tier.GENRE:
        return frozenset(canonical_genres(track.tags))
    return frozenset()


def _with_genres(
    point: FeaturePoint,
    tier: Tier,
    track: Track,
    feature_index: FeatureIndex | None,
    vector_index: VectorIndex,
) -> SideAPoint:
    genres = side_a_genres(track, tier, feature_index, vector_index)
    return SideAPoint(point, tier, genres)


def resolve_side_a_track(
    track: Track,
    feature_index: FeatureIndex | None,
    vector_index: VectorIndex,
) -> SideAPoint | None:
    """Run the cascade for one track. None when it cannot be used at all.

    A track is unusable only when every tier up to `genre` failed and it has
    neither an artist nor a title to speak of (`Track` only requires them to
    be non-empty, so blank strings pass validation). Otherwise the dataset
    centroid is the last resort, or `STATIC_PRIOR` when the index is empty.
    """
    point = exact_point(track, feature_index)
    if point is not None:
        return _with_genres(point, Tier.EXACT, track, feature_index, vector_index)
    point = artist_estimate(track.artist, vector_index)
    if point is not None:
        return _with_genres(point, Tier.ARTIST, track, feature_index, vector_index)
    point = genre_estimate(track.tags)
    if point is not None:
        return _with_genres(point, Tier.GENRE, track, feature_index, vector_index)
    if _is_blank(track.artist) and _is_blank(track.title):
        return None
    # A dataset has a centroid whenever it has rows. An empty index (no
    # dataset) falls back to the static prior.
    centroid = vector_index.centroid
    return SideAPoint(centroid if centroid is not None else STATIC_PRIOR, Tier.DEFAULT)
