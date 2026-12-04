"""Discovery picks for Side B: the pool per intent, and the random selection.

See design.md "Side B Engine > Discovery picks". The dataset is a closed list.
Discovery asks an external catalog (`DiscoveryProvider`) for fresh tracks around
the Side A, estimates their mood with the Side A cascade, and offers them as a
pool. The caller picks a random subset of it and blends it into Side B.

Pools, by intent:

* Same Vibe: for up to N sampled Side A artists, their top tracks plus the top
  tracks of 1-2 random related artists.
* Deep Cut: only the top tracks of related artists of the sampled Side A
  artists. Side A artists are excluded. Selection favours low Deezer `rank`.
* Plot Twist: the chart of a genre whose estimated valence is far from the
  Side A profile, kept when the estimated valence passes the same contrast
  filter as the dataset candidates.

Randomness: every random choice goes through the `random.Random` the caller
passes in (artist sampling, related-artist sampling, the contrast genre among
near ties, and the subset selection). The global `random` module is never used.
Production seeds that object from `secrets.randbits(64)`. Tests pass a seeded
one.

Discovery never raises: a failing provider gives an empty pool. Only counts may
be logged.
"""

import asyncio
import logging
import math
import random
import statistics
from bisect import bisect_left, bisect_right
from collections import Counter
from collections.abc import Awaitable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import TypeVar

from pydantic import ValidationError

from app.aggregator.dedup import dedup_key
from app.dataset import DatasetRow, FeatureIndex
from app.dataset.deezer_genres import DEEZER_GENRES
from app.dataset.enrich import merge_tags
from app.dataset.heuristics import GENRE_PRIORS, clip01
from app.models.track import Track
from app.recommender.discovery import (
    MAX_DISCOVERY_REQUESTS,
    DiscoveredTrack,
    DiscoveryProvider,
    RelatedArtist,
)
from app.recommender.engine import passes_valence_contrast, per_artist_cap
from app.recommender.estimate import (
    Tier,
    first_artist,
    genre_estimate,
    resolve_side_a_track,
)
from app.recommender.genres import GenreProfile
from app.recommender.index import VectorIndex, artist_key
from app.recommender.models import (
    DiscoveryInfo,
    Intent,
    Origin,
    SideBCandidate,
)

logger = logging.getLogger(__name__)

T = TypeVar("T")

# Tracks asked per artist top list, and related artists asked per Side A artist.
TOP_TRACKS_LIMIT = 10
RELATED_LIMIT = 10
# Tracks asked from a genre chart.
CHART_LIMIT = 50
# Related artists whose top tracks are fetched, per sampled Side A artist.
RELATED_PICKS_MIN = 1
RELATED_PICKS_MAX = 2

# Genres within this valence distance of the best contrast count as a tie.
CONTRAST_TIE_WINDOW = 0.05

# Deep Cut selection weight: `1 - RANK_WEIGHT_SPREAD * percentile`, where the
# percentile (0..1) is the track's position by Deezer `rank` in its pool, the
# least popular being 0. The least popular track weighs 1 and the most popular
# 0.25, so every track keeps a chance and no scale of `rank` matters.
RANK_WEIGHT_SPREAD = 0.75

# Float slack when flooring `target * share`.
_FLOOR_EPSILON = 1e-9


@dataclass(frozen=True)
class SideAArtist:
    """A distinct Side A artist and the canonical genres known for them."""

    key: str
    name: str
    genres: frozenset[str] = frozenset()


@dataclass(frozen=True)
class DiscoveryPick:
    """A discovered track with its stand-in candidate and Deezer `rank`."""

    track: Track
    candidate: SideBCandidate
    rank: int | None = None


@dataclass(frozen=True)
class DiscoveryPool:
    """The filtered pool and what building it cost.

    `requests` is how many catalog requests were planned (always at most the
    budget). `contrast_genre` is set for Plot Twist.
    """

    picks: tuple[DiscoveryPick, ...] = ()
    requests: int = 0
    contrast_genre: str | None = None

    def __len__(self) -> int:
        return len(self.picks)


@dataclass(frozen=True)
class _Found:
    """A discovered track and where it came from."""

    item: DiscoveredTrack
    # None for Plot Twist.
    source: SideAArtist | None
    # Name of the related artist, or None for the Side A artist's own track.
    related_name: str | None = None


class _Budget:
    """Catalog requests left for one Side B request."""

    def __init__(self, total: int) -> None:
        self.remaining = max(0, total)
        self.spent = 0

    def take(self, wanted: int = 1) -> int:
        """Reserve up to `wanted` requests, and return how many were granted."""
        granted = max(0, min(wanted, self.remaining))
        self.remaining -= granted
        self.spent += granted
        return granted


async def _safe(awaitable: Awaitable[T], default: T) -> T:
    """Await a provider call; any failure gives `default`."""
    try:
        return await awaitable
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001 - discovery must never fail Side B
        logger.info("discovery: lookup failed (%s)", type(exc).__name__)
        return default


def _usable(key: tuple[str, str]) -> bool:
    return bool(key[0]) and bool(key[1])


# --------------------------------------------------------------------------
# Side A artists
# --------------------------------------------------------------------------


def side_a_artists(
    side_a: Sequence[Track],
    vector_index: VectorIndex,
    feature_index: FeatureIndex | None,
) -> list[SideAArtist]:
    """Distinct Side A artists in first-seen order, with their genres.

    The name is the first credited artist, because that is what a catalog
    search can match. The genres are the union of the genres the Side A
    cascade assigned to the artist's tracks, else the artist's dataset genres.
    """
    names: dict[str, str] = {}
    genres: dict[str, set[str]] = {}
    for track in side_a:
        name = first_artist(track.artist) or track.artist.strip()
        if not name:
            continue
        key = artist_key(name)
        if key not in names:
            names[key] = name
            genres[key] = set()
        resolved = resolve_side_a_track(track, feature_index, vector_index)
        if resolved is not None:
            genres[key] |= resolved.genres
    return [
        SideAArtist(key, names[key], frozenset(genres[key] or vector_index.artist_genres(key)))
        for key in names
    ]


def _side_a_artist_keys(side_a: Sequence[Track]) -> set[str]:
    """Normalized keys of every Side A artist, full credit and first artist.

    Superset of the engine's `artist_key(track.artist)`: a "Dua Lipa & Elton
    John" credit also excludes "Dua Lipa".
    """
    keys: set[str] = set()
    for track in side_a:
        keys.add(artist_key(track.artist))
        first = first_artist(track.artist)
        if first:
            keys.add(artist_key(first))
    return keys


# --------------------------------------------------------------------------
# Plot Twist: the contrasting genre
# --------------------------------------------------------------------------


def choose_contrast_genre(profile_valence: float, rng: random.Random) -> str | None:
    """The charted genre that contrasts most with `profile_valence`, or None.

    A genre is eligible when it has a Deezer chart and both its prior valence
    and the valence the cascade would estimate for it (`genre_estimate`, which
    the contrast filter then sees) are at least 0.3 from the profile's. The
    second condition keeps the pick from being a genre whose estimate is
    squeezed toward the middle and would be filtered out entirely.

    The winner has the largest prior distance. Genres within
    `CONTRAST_TIE_WINDOW` of it tie, and `rng` picks among them (sorted by name,
    so a seed fixes the choice). `rng` is not used without a tie.
    """
    distances: dict[str, float] = {}
    for genre in sorted(set(DEEZER_GENRES.values())):
        prior = GENRE_PRIORS.get(genre)
        estimate = genre_estimate([genre])
        if prior is None or estimate is None:
            continue
        if not (
            passes_valence_contrast(prior.valence, profile_valence)
            and passes_valence_contrast(estimate.valence, profile_valence)
        ):
            continue
        distances[genre] = abs(prior.valence - profile_valence)
    if not distances:
        return None
    best = max(distances.values())
    tied = [g for g, d in distances.items() if best - d <= CONTRAST_TIE_WINDOW + _FLOOR_EPSILON]
    return tied[0] if len(tied) == 1 else rng.choice(tied)


# --------------------------------------------------------------------------
# Collecting tracks
# --------------------------------------------------------------------------


async def _collect_artist_tracks(
    intent: Intent,
    sampled: Sequence[SideAArtist],
    provider: DiscoveryProvider,
    rng: random.Random,
    budget: _Budget,
    side_a_keys: set[str],
) -> list[_Found]:
    """Tracks around the sampled Side A artists (Same Vibe and Deep Cut).

    1. Find each artist.
    2. For each found artist, its related artists, and (Same Vibe) its top
       tracks.
    3. Pick 1-2 related artists per found artist at random and fetch their top
       tracks, while the budget lasts. Everyone gets a first related artist
       before anyone gets a second.
    """
    same_vibe = intent is Intent.SAME_VIBE
    budget.take(len(sampled))
    ids = await asyncio.gather(*(_safe(provider.find_artist(a.name), None) for a in sampled))
    located = [(artist, ident) for artist, ident in zip(sampled, ids, strict=True) if ident]

    related_calls = []
    top_calls = []
    for artist, ident in located:
        budget.take(1)
        related_calls.append(_safe(provider.related_artists(ident, RELATED_LIMIT), []))
        if same_vibe:
            budget.take(1)
            top_calls.append(_safe(provider.artist_top_tracks(ident, TOP_TRACKS_LIMIT), []))
    related_lists, own_tops = await asyncio.gather(
        asyncio.gather(*related_calls), asyncio.gather(*top_calls)
    )

    found: list[_Found] = []
    if same_vibe:
        for (artist, _), tops in zip(located, own_tops, strict=True):
            found.extend(_Found(item, artist) for item in tops)

    # Related artists to fetch: a random 1-2 per Side A artist.
    chosen: list[tuple[SideAArtist, list[RelatedArtist]]] = []
    for (artist, _), related in zip(located, related_lists, strict=True):
        candidates = [
            r
            for r in related
            if r.id and (same_vibe or artist_key(r.name) not in side_a_keys)
        ]
        if not candidates:
            continue
        count = min(rng.randint(RELATED_PICKS_MIN, RELATED_PICKS_MAX), len(candidates))
        chosen.append((artist, rng.sample(candidates, count)))

    fetches: list[tuple[SideAArtist, RelatedArtist]] = []
    for round_index in range(RELATED_PICKS_MAX):
        for artist, picked in chosen:
            if round_index < len(picked) and budget.take(1):
                fetches.append((artist, picked[round_index]))
    results = await asyncio.gather(
        *(_safe(provider.artist_top_tracks(r.id, TOP_TRACKS_LIMIT), []) for _, r in fetches)
    )
    for (artist, related), tops in zip(fetches, results, strict=True):
        found.extend(_Found(item, artist, related.name) for item in tops)
    return found


# --------------------------------------------------------------------------
# Estimating and filtering
# --------------------------------------------------------------------------


def _primary_genre(genres: frozenset[str], genre_profile: GenreProfile) -> str | None:
    """The genre heaviest in the Side A profile, then by name."""
    return min(
        genres, key=lambda g: (-genre_profile.weights.get(g, 0.0), g), default=None
    )


def _context_genres(found: _Found, vector_index: VectorIndex) -> frozenset[str]:
    """Genres a discovered track inherits from where it was found.

    A related artist's own genres when the dataset has them, else the genres of
    the Side A artist the pick comes from.
    """
    if found.source is None:
        return frozenset()
    if found.related_name is not None:
        own = vector_index.artist_genres(artist_key(found.related_name))
        if own:
            return own
    return found.source.genres


def _stand_in(
    found: _Found,
    genres: frozenset[str],
    intent: Intent,
    genre_profile: GenreProfile,
    vector_index: VectorIndex,
    feature_index: FeatureIndex | None,
    chart_genre: str | None,
    profile_valence: float,
) -> DiscoveryPick | None:
    """Estimate the track's mood with the Side A cascade and wrap it, or None.

    The cascade is the one used for Side A tracks (exact, artist, genre,
    default). The inferred genres are given to it as the track's tags, so a
    track with no better data falls to the genre tier. The response `Track` is
    not changed: only the stand-in row carries those genres.
    """
    track = found.item.track
    tagged = track.model_copy(update={"tags": merge_tags(track.tags, sorted(genres))})
    resolved = resolve_side_a_track(tagged, feature_index, vector_index)
    if resolved is None:
        return None
    point = resolved.point
    if intent is Intent.PLOT_TWIST and not passes_valence_contrast(
        point.valence, profile_valence
    ):
        return None
    try:
        row = DatasetRow(
            dataset_id=f"discovery:{track.track_id}",
            artist=track.artist,
            title=track.title,
            energy=clip01(point.energy),
            valence=clip01(point.valence),
            tempo=point.tempo,
            danceability=point.danceability,
            tags=sorted(genres),
            duration_sec=track.duration_sec,
        )
    except ValidationError:
        return None
    info = DiscoveryInfo(
        intent=intent,
        artist=found.source.name if found.source is not None else None,
        related=found.related_name is not None,
        genre=chart_genre or _primary_genre(genres, genre_profile),
        inferred_genres=genres,
        tier=resolved.tier.value,
    )
    candidate = SideBCandidate(
        row=row,
        score=0.0,
        origin=Origin.DISCOVERY,
        discovery=info,
        tempo_estimated=resolved.tier is not Tier.EXACT,
    )
    return DiscoveryPick(track, candidate, found.item.rank)


def _mark_lesser_heard(picks: list[DiscoveryPick]) -> list[DiscoveryPick]:
    """Deep Cut: flag the picks whose rank is below the pool's median rank."""
    ranks = [p.rank for p in picks if p.rank is not None]
    if not ranks:
        return picks
    median = statistics.median(ranks)
    marked: list[DiscoveryPick] = []
    for pick in picks:
        info = pick.candidate.discovery
        if info is not None and pick.rank is not None and pick.rank < median:
            pick = replace(
                pick, candidate=replace(pick.candidate, discovery=replace(info, lesser_heard=True))
            )
        marked.append(pick)
    return marked


def _build_picks(
    found: Sequence[_Found],
    intent: Intent,
    side_a: Sequence[Track],
    side_a_keys: set[str],
    genre_profile: GenreProfile,
    vector_index: VectorIndex,
    feature_index: FeatureIndex | None,
    chart_genre: str | None,
    profile_valence: float,
) -> list[DiscoveryPick]:
    """Filter, dedupe and estimate the collected tracks, keeping their order."""
    seen_ids = {t.track_id for t in side_a}
    seen_keys = {key for t in side_a if _usable(key := dedup_key(t.artist, t.title))}
    picks: list[DiscoveryPick] = []
    for item in found:
        track = item.item.track
        key = dedup_key(track.artist, track.title)
        if track.track_id in seen_ids or (_usable(key) and key in seen_keys):
            continue
        if intent is Intent.DEEP_CUT_DISCOVERY and artist_key(track.artist) in side_a_keys:
            continue
        pick = _stand_in(
            item,
            frozenset({chart_genre}) if chart_genre else _context_genres(item, vector_index),
            intent,
            genre_profile,
            vector_index,
            feature_index,
            chart_genre,
            profile_valence,
        )
        if pick is None:
            continue
        seen_ids.add(track.track_id)
        if _usable(key):
            seen_keys.add(key)
        picks.append(pick)
    return _mark_lesser_heard(picks) if intent is Intent.DEEP_CUT_DISCOVERY else picks


# --------------------------------------------------------------------------
# Building the pool
# --------------------------------------------------------------------------


async def build_pool(
    intent: Intent,
    side_a: Sequence[Track],
    provider: DiscoveryProvider,
    rng: random.Random,
    *,
    vector_index: VectorIndex | None,
    feature_index: FeatureIndex | None,
    profile: Mapping[str, float],
    genre_profile: GenreProfile,
    artist_sample: int,
    max_requests: int = MAX_DISCOVERY_REQUESTS,
) -> DiscoveryPool:
    """The discovery pool for `intent`. Never raises, and may be empty.

    It makes at most `max_requests` provider calls. An empty pool means there
    was nothing usable: no Side A artist could be found, every lookup failed,
    or everything was filtered out.
    """
    intent = Intent(intent)
    if vector_index is None or max_requests <= 0:
        return DiscoveryPool()
    budget = _Budget(max_requests)
    side_a_keys = _side_a_artist_keys(side_a)
    chart_genre: str | None = None
    try:
        if intent is Intent.PLOT_TWIST:
            chart_genre = choose_contrast_genre(profile["valence"], rng)
            if chart_genre is None:
                return DiscoveryPool()
            budget.take(1)
            charted = await _safe(provider.genre_chart_tracks(chart_genre, CHART_LIMIT), [])
            found = [_Found(item, None) for item in charted]
        else:
            artists = side_a_artists(side_a, vector_index, feature_index)
            # Finding an artist costs one request, and so do its related
            # artists and (Same Vibe) its top tracks.
            per_artist_requests = 3 if intent is Intent.SAME_VIBE else 2
            count = min(artist_sample, len(artists), max_requests // per_artist_requests)
            if count <= 0:
                return DiscoveryPool(requests=budget.spent)
            sampled = rng.sample(artists, count)
            found = await _collect_artist_tracks(
                intent, sampled, provider, rng, budget, side_a_keys
            )
        picks = _build_picks(
            found,
            intent,
            side_a,
            side_a_keys,
            genre_profile,
            vector_index,
            feature_index,
            chart_genre,
            profile["valence"],
        )
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001 - discovery must never fail Side B
        logger.info("discovery: pool not built (%s)", type(exc).__name__)
        return DiscoveryPool(requests=budget.spent)
    return DiscoveryPool(tuple(picks), budget.spent, chart_genre)


# --------------------------------------------------------------------------
# Choosing from the pool
# --------------------------------------------------------------------------


def pick_count(target: int, max_share: float, pool_size: int, rng: random.Random) -> int:
    """How many discovery picks to add: D in `1..max(1, floor(target * max_share))`.

    `target` is the dataset-based track count. 0 when the pool is empty or
    `max_share` is 0 (discovery switched off by share). Uses `rng` once
    otherwise.
    """
    if pool_size <= 0 or max_share <= 0:
        return 0
    upper = max(1, math.floor(target * max_share + _FLOOR_EPSILON))
    return rng.randint(1, upper)


def rank_weights(ranks: Sequence[int | None]) -> list[float]:
    """Deep Cut selection weights: `1 - 0.75 * percentile` of the Deezer `rank`.

    The percentile is the track's position among the known ranks scaled to
    0..1, with the least popular (lowest rank) at 0. Tied ranks share the mean
    position. A missing rank counts as the middle (0.5), and a lone known rank
    as 0.
    """
    known = sorted(r for r in ranks if r is not None)
    weights: list[float] = []
    for rank in ranks:
        if rank is None:
            percentile = 0.5
        elif len(known) < 2:
            percentile = 0.0
        else:
            first, last = bisect_left(known, rank), bisect_right(known, rank) - 1
            percentile = (first + last) / 2 / (len(known) - 1)
        weights.append(1.0 - RANK_WEIGHT_SPREAD * percentile)
    return weights


def select_picks(
    pool: DiscoveryPool,
    count: int,
    side_a: Sequence[Track],
    intent: Intent,
    rng: random.Random,
) -> list[DiscoveryPick]:
    """Up to `count` random picks from `pool`, in the order they were drawn.

    Same Vibe and Plot Twist draw uniformly. Deep Cut draws by `rank_weights`,
    favouring low-rank tracks. A draw is skipped when it duplicates Side A or an
    earlier pick (by `track_id` or `dedup_key`), or when its artist already has
    the per-artist cap. Draws are without replacement, so the result may be
    shorter than `count`.
    """
    intent = Intent(intent)
    if count <= 0:
        return []
    remaining = list(pool.picks)
    weights = (
        rank_weights([p.rank for p in remaining])
        if intent is Intent.DEEP_CUT_DISCOVERY
        else None
    )
    cap = per_artist_cap(intent)
    seen_ids = {t.track_id for t in side_a}
    seen_keys = {key for t in side_a if _usable(key := dedup_key(t.artist, t.title))}
    taken: Counter[str] = Counter()
    selected: list[DiscoveryPick] = []
    while remaining and len(selected) < count:
        if weights is None:
            index = rng.randrange(len(remaining))
        else:
            index = rng.choices(range(len(remaining)), weights=weights, k=1)[0]
            weights.pop(index)
        pick = remaining.pop(index)
        track = pick.track
        key = dedup_key(track.artist, track.title)
        artist = artist_key(track.artist)
        if (
            track.track_id in seen_ids
            or (_usable(key) and key in seen_keys)
            or taken[artist] >= cap
        ):
            continue
        seen_ids.add(track.track_id)
        if _usable(key):
            seen_keys.add(key)
        taken[artist] += 1
        selected.append(pick)
    return selected
