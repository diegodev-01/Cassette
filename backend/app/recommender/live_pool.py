"""The live pool for Side B: tracks found through external catalogs, per intent.

See design.md "Side B Engine > Live discovery". The dataset is a closed list.
Live discovery asks external catalogs (`DiscoveryProvider`: Deezer, Audius,
iTunes) for tracks around the Side A, estimates their mood with the Side A
cascade, and offers them as a pool. `live_select` scores and samples it, and
`resolve` fits the sample onto the side. The catalog (dataset) only fills what
the live tracks cannot.

Pools, by intent (the sources come from the live checks in `discovery.py`):

* Same Vibe: for up to N sampled Side A artists, their related artists' top
  tracks (Deezer, 1-2 related artists each) and a few of their own top tracks
  (a small share); the Deezer chart and the Audius trending list of the Side A's
  top genres; and one related artist's songs on iTunes, for source variety.
* Deep Cut: related artists only (Deezer top tracks, plus one on iTunes), and
  genre deep cuts: the lower half by rank of a Deezer chart and the Audius
  trending list of the Side A's top genre. Every artist credited on a track is
  compared with every Side A artist (see `side_a_credit_keys`).
* Plot Twist: the charts and trending lists of the 1-2 genres whose valence
  prior is farthest from the profile's, with RNG tie-breaks and no minimum
  distance. A track is kept only when its estimated valence passes the same 0.3
  contrast filter as dataset candidates, so the contrast is enforced per track.

Language pool: with a restricted pool (`LanguagePool`), a few language-oriented
sources are added next to these (see `app.recommender.language_sources`), within
the same request cap and after the intent's genre sources. They never replace an
intent source. Their picks carry a canonical genre for the mood estimate but the
note does not name it. Plot Twist also ranks contrast genres tied to unselected
languages below the others (`GENRE_LANGUAGES`).

Randomness: every random choice goes through the `random.Random` the caller
passes in. The global `random` module is never used. Production seeds that
object from `secrets.randbits(64)`. Tests pass a seeded one.

Lookups never raise (the provider turns failures into empty results), and the
pool does not hide other exceptions: the caller owns the guard. Only counts may
be logged.
"""

import asyncio
import logging
import random
import statistics
from bisect import bisect_left, bisect_right
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace

from pydantic import ValidationError

from app.aggregator.dedup import dedup_key, is_playable
from app.dataset import DatasetRow, FeatureIndex
from app.dataset.deezer_genres import DEEZER_GENRE_IDS, DEEZER_GENRES
from app.dataset.enrich import merge_tags
from app.dataset.heuristics import GENRE_PRIORS, clip01, resolve_tempo
from app.models.track import Source, Track
from app.recommender.discovery import (
    AUDIUS_GENRES,
    AUDIUS_WINDOWS,
    DiscoveredTrack,
    DiscoveryProvider,
    RelatedArtist,
)
from app.recommender.engine import passes_valence_contrast
from app.recommender.estimate import (
    Tier,
    first_artist,
    genre_estimate,
    resolve_side_a_track,
)
from app.recommender.genres import GenreProfile
from app.recommender.index import (
    VectorIndex,
    artist_key,
    credit_keys,
    side_a_credit_keys,
)
from app.recommender.language import ANY_LANGUAGE, LanguagePool, detect_language
from app.recommender.language_sources import (
    LanguageSource,
    choose_language_sources,
    language_budget,
)
from app.recommender.models import (
    Context,
    Intent,
    LiveInfo,
    Origin,
    SideBCandidate,
)

logger = logging.getLogger(__name__)

# Tracks asked per artist top list, and related artists asked per Side A artist.
TOP_TRACKS_LIMIT = 10
RELATED_LIMIT = 10
# Tracks asked from a Deezer genre chart. Deep Cut asks for more, because it
# keeps only the lower half by rank.
CHART_LIMIT = 50
DEEP_CHART_LIMIT = 100
# Tracks asked from an Audius trending list and from an iTunes artist search.
TRENDING_LIMIT = 25
ITUNES_LIMIT = 15
# Related artists whose top tracks are fetched, per sampled Side A artist.
RELATED_PICKS_MIN = 1
RELATED_PICKS_MAX = 2
# Most own top tracks kept per sampled Side A artist (Same Vibe). A small share
# next to the 10-20 tracks of its related artists.
OWN_TOP_PER_ARTIST = 3
# How many of the Side A's top genres feed the genre sources.
GENRE_SOURCES = 2
# Contrasting genres picked for Plot Twist: 1 or 2.
CONTRAST_GENRES_MIN = 1
CONTRAST_GENRES_MAX = 2

# Genres within this valence distance of the best contrast count as a tie.
CONTRAST_TIE_WINDOW = 0.05

# Float slack when comparing distances.
_EPSILON = 1e-9


@dataclass(frozen=True)
class SideAArtist:
    """A distinct Side A artist and the canonical genres known for them."""

    key: str
    name: str
    genres: frozenset[str] = frozenset()


@dataclass(frozen=True)
class LivePick:
    """A live track with its stand-in candidate and popularity.

    `rank` is the Deezer `rank` or the Audius play count (higher is more
    popular), None when the source has none. Compare it only within a source.
    """

    track: Track
    candidate: SideBCandidate
    rank: int | None = None


@dataclass(frozen=True)
class LivePool:
    """The filtered pool. `contrast_genres` is set for Plot Twist."""

    picks: tuple[LivePick, ...] = ()
    contrast_genres: tuple[str, ...] = ()

    def __len__(self) -> int:
        return len(self.picks)


@dataclass(frozen=True)
class _Found:
    """A discovered track and where it came from."""

    item: DiscoveredTrack
    context: Context
    # The Side A artist it comes from (None for genre contexts).
    source: SideAArtist | None = None
    # Name of the related artist, for the related context.
    related_name: str | None = None
    # The chart or trending genre, for the genre contexts.
    genre: str | None = None
    # Whether the note may name `genre`. False for language-oriented sources: the
    # genre only feeds the mood estimate and the quotas.
    named: bool = True


class _Plan:
    """Requests this pool may still plan, so it never asks more than the cap."""

    def __init__(self, total: int) -> None:
        self.remaining = max(0, total)

    def take(self, wanted: int = 1) -> int:
        """Reserve up to `wanted` requests, and return how many were granted."""
        granted = max(0, min(wanted, self.remaining))
        self.remaining -= granted
        return granted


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


# --------------------------------------------------------------------------
# Plot Twist: the contrasting genres
# --------------------------------------------------------------------------


def _contrast_distances(
    profile_valence: float, exclude: Sequence[str], languages: LanguagePool = ANY_LANGUAGE
) -> dict[str, float]:
    """Valence distance of every genre with a live source. See `choose_contrast_genre`.

    With a restricted language pool, genres tied to unselected languages are
    left out as long as some other genre is left (they rank below, they are not
    excluded).
    """
    candidates = sorted((set(DEEZER_GENRES.values()) | set(AUDIUS_GENRES)) - set(exclude))
    distances = {
        genre: abs(GENRE_PRIORS[genre].valence - profile_valence)
        for genre in candidates
        if genre in GENRE_PRIORS
    }
    fitting = {g: d for g, d in distances.items() if languages.fits_genres([g])}
    return fitting or distances


def choose_contrast_genre(
    profile_valence: float,
    rng: random.Random,
    exclude: Sequence[str] = (),
    languages: LanguagePool = ANY_LANGUAGE,
) -> str | None:
    """The genre with a live source whose valence prior is farthest from `profile_valence`.

    A genre is eligible when it has a Deezer chart or an Audius trending list.
    There is no minimum distance at this level: a profile near the middle has no
    genre 0.3 away, and the contrast that matters is per track (the 0.3 filter
    on each track's estimated valence, see `_stand_in`). Genres in `exclude` are
    skipped. A restricted `languages` pool ranks genres tied to unselected
    languages (`latin` for a pool without `es` or `pt`) below the rest.

    The winner has the largest prior distance. Genres within
    `CONTRAST_TIE_WINDOW` of it tie, and `rng` picks among them (sorted by name,
    so a seed fixes the choice). `rng` is not used without a tie.
    """
    distances = _contrast_distances(profile_valence, exclude, languages)
    if not distances:
        return None
    best = max(distances.values())
    tied = [g for g, d in distances.items() if best - d <= CONTRAST_TIE_WINDOW + _EPSILON]
    return tied[0] if len(tied) == 1 else rng.choice(tied)


def choose_contrast_genres(
    profile_valence: float, rng: random.Random, languages: LanguagePool = ANY_LANGUAGE
) -> list[str]:
    """1 or 2 contrasting genres (the count is random), best contrast first."""
    count = rng.randint(CONTRAST_GENRES_MIN, CONTRAST_GENRES_MAX)
    chosen: list[str] = []
    for _ in range(count):
        genre = choose_contrast_genre(profile_valence, rng, exclude=chosen, languages=languages)
        if genre is None:
            break
        chosen.append(genre)
    return chosen


# --------------------------------------------------------------------------
# Collecting tracks
# --------------------------------------------------------------------------


def _lower_half(items: Sequence[DiscoveredTrack]) -> list[DiscoveredTrack]:
    """The tracks whose popularity is below the median of the list (Deep Cut).

    Tracks without a popularity are dropped. A list with none is returned whole.
    """
    ranks = [d.rank for d in items if d.rank is not None]
    if not ranks:
        return list(items)
    median = statistics.median(ranks)
    return [d for d in items if d.rank is not None and d.rank < median]


@dataclass(frozen=True)
class _GenreCalls:
    """The genre-source lookups planned for one pool."""

    charted: tuple[str, ...] = ()
    trending: tuple[str, ...] = ()
    windows: tuple[str, ...] = ()
    limit: int = CHART_LIMIT
    deep: bool = False
    context: Context = Context.GENRE


def _plan_genre_sources(
    genres: Sequence[str],
    trending_genres: Sequence[str],
    context: Context,
    deep: bool,
    rng: random.Random,
    plan: _Plan,
) -> _GenreCalls:
    """Reserve requests for Deezer charts of `genres` and Audius lists of `trending_genres`.

    Synchronous on purpose: callers reserve these first, before any await, so
    that the lookups planned later cannot starve them.
    """
    charted = [g for g in genres if g in DEEZER_GENRE_IDS]
    charted = charted[: plan.take(len(charted))]
    trending = [g for g in trending_genres if g in AUDIUS_GENRES]
    trending = trending[: plan.take(len(trending))]
    windows = tuple(rng.choice(AUDIUS_WINDOWS) for _ in trending)
    return _GenreCalls(
        tuple(charted),
        tuple(trending),
        windows,
        DEEP_CHART_LIMIT if deep else CHART_LIMIT,
        deep,
        context,
    )


async def _fetch_genre_sources(planned: _GenreCalls, provider: DiscoveryProvider) -> list[_Found]:
    """Run the planned chart and trending lookups. Deep Cut keeps the lower half by rank."""
    charts, trends = await asyncio.gather(
        asyncio.gather(*(provider.genre_chart_tracks(g, planned.limit) for g in planned.charted)),
        asyncio.gather(
            *(
                provider.genre_trending(g, TRENDING_LIMIT, w)
                for g, w in zip(planned.trending, planned.windows, strict=True)
            )
        ),
    )
    found: list[_Found] = []
    for genre, items in zip(planned.charted, charts, strict=True):
        kept = _lower_half(items) if planned.deep else items
        found.extend(_Found(item, planned.context, genre=genre) for item in kept)
    for genre, items in zip(planned.trending, trends, strict=True):
        found.extend(_Found(item, planned.context, genre=genre) for item in items)
    return found


@dataclass(frozen=True)
class _LanguageCalls:
    """The language-source lookups planned for one pool."""

    sources: tuple[LanguageSource, ...] = ()
    # One Audius window per trending source, in order.
    windows: tuple[str, ...] = ()
    deep: bool = False


def _plan_language_sources(
    languages: LanguagePool,
    genre_calls: _GenreCalls,
    deep: bool,
    rng: random.Random,
    plan: _Plan,
) -> _LanguageCalls:
    """Reserve requests for the language sources of a restricted pool.

    Synchronous, called right after the intent's genre sources are reserved and
    before the rest, so the cap holds: the sources it reserves come out of the
    lowest-priority intent lookups, never out of the genre sources. A chart or
    trending list the intent already planned is not asked twice.
    """
    if not languages.restricted:
        return _LanguageCalls()
    skip = {("chart", g) for g in genre_calls.charted} | {
        ("trending", g) for g in genre_calls.trending
    }
    wanted = choose_language_sources(languages, rng, language_budget(plan.remaining), skip)
    sources = tuple(source for source in wanted if plan.take(1))
    windows = tuple(rng.choice(AUDIUS_WINDOWS) for s in sources if s.kind == "trending")
    return _LanguageCalls(sources, windows, deep)


async def _fetch_language_sources(
    planned: _LanguageCalls, provider: DiscoveryProvider
) -> list[_Found]:
    """Run the planned language lookups. Deep Cut keeps the lower half of a chart by rank."""
    if not planned.sources:
        return []
    windows = iter(planned.windows)

    def lookup(source: LanguageSource):  # noqa: ANN202 - one awaitable per kind
        if source.kind == "chart":
            return provider.genre_chart_tracks(source.key, CHART_LIMIT)
        if source.kind == "trending":
            return provider.genre_trending(source.key, TRENDING_LIMIT, next(windows))
        return provider.genre_term_tracks(source.key, ITUNES_LIMIT, source.country)

    results = await asyncio.gather(*(lookup(source) for source in planned.sources))
    found: list[_Found] = []
    for source, items in zip(planned.sources, results, strict=True):
        kept = _lower_half(items) if planned.deep and source.kind == "chart" else items
        found.extend(
            _Found(item, Context.GENRE, genre=source.genre, named=False) for item in kept
        )
    return found


async def _collect_around_artists(
    intent: Intent,
    sampled: Sequence[SideAArtist],
    provider: DiscoveryProvider,
    rng: random.Random,
    plan: _Plan,
    side_a_keys: frozenset[str],
    genre_profile: GenreProfile,
    languages: LanguagePool = ANY_LANGUAGE,
) -> list[_Found]:
    """Tracks around the Side A (Same Vibe and Deep Cut).

    Requests are planned in this priority, and the plan never exceeds the
    provider's remaining cap: genre sources, language sources (restricted pool
    only), finding the sampled artists, related-artist lists, own top tracks
    (Same Vibe), related artists' top tracks, then one related artist on iTunes.

    1. Genre sources (charts, trending) run next to finding the artists.
    2. For each found artist: its related artists and (Same Vibe) top tracks.
    3. 1-2 related artists per found artist are picked at random and their top
       tracks fetched, everyone getting a first before anyone gets a second.
       One more related artist's songs come from iTunes, for variety.
    """
    same_vibe = intent is Intent.SAME_VIBE
    top_genres = [g for g, _ in genre_profile.top(GENRE_SOURCES)]
    # Reserved first. One trending list is enough for variety: the top genre.
    genre_calls = _plan_genre_sources(
        top_genres, top_genres[:1], Context.GENRE, not same_vibe, rng, plan
    )
    language_calls = _plan_language_sources(languages, genre_calls, not same_vibe, rng, plan)
    sampled = list(sampled)[: plan.take(len(sampled))]
    genre_found, language_found, ids = await asyncio.gather(
        _fetch_genre_sources(genre_calls, provider),
        _fetch_language_sources(language_calls, provider),
        asyncio.gather(*(provider.find_artist(a.name) for a in sampled)),
    )
    found: list[_Found] = [*genre_found, *language_found]
    located = [(a, ident) for a, ident in zip(sampled, ids, strict=True) if ident]

    related_located = located[: plan.take(len(located))]
    related_calls = [provider.related_artists(ident, RELATED_LIMIT) for _, ident in related_located]
    own_located = located[: plan.take(len(located))] if same_vibe else []
    own_calls = [provider.artist_top_tracks(ident, TOP_TRACKS_LIMIT) for _, ident in own_located]
    related_lists, own_tops = await asyncio.gather(
        asyncio.gather(*related_calls), asyncio.gather(*own_calls)
    )

    for (artist, _), tops in zip(own_located, own_tops, strict=True):
        kept = rng.sample(tops, min(OWN_TOP_PER_ARTIST, len(tops)))
        found.extend(_Found(item, Context.OWN, artist) for item in kept)

    # Related artists to fetch: a random 1-2 per Side A artist.
    chosen: list[tuple[SideAArtist, list[RelatedArtist]]] = []
    leftovers: list[tuple[SideAArtist, RelatedArtist]] = []
    for (artist, _), related in zip(related_located, related_lists, strict=True):
        candidates = [
            r
            for r in related
            if r.id and (same_vibe or not (credit_keys(r.name) & side_a_keys))
        ]
        if not candidates:
            continue
        count = min(rng.randint(RELATED_PICKS_MIN, RELATED_PICKS_MAX), len(candidates))
        picked = rng.sample(candidates, count)
        chosen.append((artist, picked))
        leftovers.extend((artist, r) for r in candidates if r not in picked)

    fetches: list[tuple[SideAArtist, RelatedArtist]] = []
    for round_index in range(RELATED_PICKS_MAX):
        for artist, picked in chosen:
            if round_index < len(picked) and plan.take(1):
                fetches.append((artist, picked[round_index]))
    # One related artist on iTunes: a leftover when there is one, else one
    # already fetched from Deezer (the pool dedups identical songs).
    itunes_choices = leftovers or fetches
    itunes_pick = (
        rng.choice(itunes_choices) if itunes_choices and plan.take(1) else None
    )
    results, itunes = await asyncio.gather(
        asyncio.gather(
            *(provider.artist_top_tracks(r.id, TOP_TRACKS_LIMIT) for _, r in fetches)
        ),
        provider.artist_tracks(itunes_pick[1].name, ITUNES_LIMIT)
        if itunes_pick is not None
        else _nothing(),
    )
    for (artist, related), tops in zip(fetches, results, strict=True):
        found.extend(_Found(item, Context.RELATED, artist, related.name) for item in tops)
    if itunes_pick is not None:
        artist, related = itunes_pick
        found.extend(_Found(item, Context.RELATED, artist, related.name) for item in itunes)
    return found


async def _nothing() -> list[DiscoveredTrack]:
    return []


# --------------------------------------------------------------------------
# Estimating and filtering
# --------------------------------------------------------------------------


def _primary_genre(genres: frozenset[str], genre_profile: GenreProfile) -> str | None:
    """The genre heaviest in the Side A profile, then by name."""
    return min(
        genres, key=lambda g: (-genre_profile.weights.get(g, 0.0), g), default=None
    )


def _inferred_genres(
    found: _Found, vector_index: VectorIndex, genre_profile: GenreProfile
) -> frozenset[str]:
    """Genres a live track inherits from where it was found.

    A chart or trending genre is the track's genre. A related artist's own
    genres when the dataset has them, else the genres of the Side A artist it
    comes from, else the top genre of the Side A profile.
    """
    if found.context in (Context.GENRE, Context.CONTRAST):
        return frozenset({found.genre}) if found.genre else frozenset()
    assert found.source is not None
    genres = frozenset()
    if found.related_name is not None:
        genres = vector_index.artist_genres(artist_key(found.related_name))
    genres = genres or found.source.genres
    top = genre_profile.top_genre
    return genres or (frozenset({top}) if top else frozenset())


def _stand_in(
    found: _Found,
    genres: frozenset[str],
    intent: Intent,
    genre_profile: GenreProfile,
    vector_index: VectorIndex,
    feature_index: FeatureIndex | None,
    profile_valence: float,
) -> LivePick | None:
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
    genre = found.genre or _primary_genre(genres, genre_profile)
    tempo, tempo_estimated = point.tempo, resolved.tier is not Tier.EXACT
    if found.item.bpm is not None:
        # An Audius BPM is a measurement: it replaces the estimated tempo after
        # the same half/double correction and 60-200 fold the dataset uses.
        measured = resolve_tempo(found.item.bpm, genre or "", source="audius")
        if measured is not None:
            tempo, tempo_estimated = measured.tempo, False
            if resolved.tier is Tier.GENRE:
                # A genre estimate only knew the genre's typical tempo. With the
                # real one, the energy and valence terms that depend on tempo
                # (and the Plot Twist filter below) vary from track to track.
                point = genre_estimate(tagged.tags, tempo=tempo) or point
    if intent is Intent.PLOT_TWIST and not passes_valence_contrast(
        point.valence, profile_valence
    ):
        return None
    try:
        row = DatasetRow(
            dataset_id=f"live:{track.track_id}",
            artist=track.artist,
            title=track.title,
            energy=clip01(point.energy),
            valence=clip01(point.valence),
            tempo=tempo,
            danceability=point.danceability,
            tags=sorted(genres),
            duration_sec=track.duration_sec,
        )
    except ValidationError:
        return None
    info = LiveInfo(
        intent=intent,
        context=found.context,
        artist=found.source.name if found.source is not None else None,
        genre=genre if found.named else None,
        side_a_genre=genre_profile.top_genre,
        inferred_genres=genres,
        tier=resolved.tier.value,
    )
    candidate = SideBCandidate(
        row=row,
        score=0.0,
        origin=Origin.LIVE,
        live=info,
        tempo_estimated=tempo_estimated,
        # The track's own title, artist and tags: not the genre it was found in.
        language=detect_language(track.title, track.artist, track.tags).language,
    )
    return LivePick(track, candidate, found.item.rank)


def _by_source(picks: Sequence[LivePick]) -> dict[Source, list[int]]:
    """Pick positions grouped by source: popularity is only comparable within one."""
    groups: dict[Source, list[int]] = defaultdict(list)
    for position, pick in enumerate(picks):
        groups[pick.track.source].append(position)
    return groups


def popularity_percentiles(picks: Sequence[LivePick]) -> list[float]:
    """Each pick's popularity percentile (0 least popular .. 1 most), per source.

    The percentile is the pick's position among the known popularities of its
    source in the pool, scaled to 0..1. Tied values share the mean position. A
    missing popularity counts as the middle (0.5), and a lone known one as 0.
    """
    percentiles = [0.5] * len(picks)
    for positions in _by_source(picks).values():
        known = sorted(r for p in positions if (r := picks[p].rank) is not None)
        for position in positions:
            rank = picks[position].rank
            if rank is None:
                continue
            if len(known) < 2:
                percentiles[position] = 0.0
                continue
            first, last = bisect_left(known, rank), bisect_right(known, rank) - 1
            percentiles[position] = (first + last) / 2 / (len(known) - 1)
    return percentiles


def _mark_lesser_heard(picks: list[LivePick]) -> list[LivePick]:
    """Deep Cut: flag the picks whose popularity is below their pool's median.

    The median is taken per source, among the picks that have a popularity.
    """
    marked = list(picks)
    for positions in _by_source(picks).values():
        ranks = [r for p in positions if (r := picks[p].rank) is not None]
        if not ranks:
            continue
        median = statistics.median(ranks)
        for position in positions:
            pick = picks[position]
            info = pick.candidate.live
            if info is not None and pick.rank is not None and pick.rank < median:
                marked[position] = replace(
                    pick, candidate=replace(pick.candidate, live=replace(info, lesser_heard=True))
                )
    return marked


def _build_picks(
    found: Sequence[_Found],
    intent: Intent,
    side_a: Sequence[Track],
    side_a_keys: frozenset[str],
    genre_profile: GenreProfile,
    vector_index: VectorIndex,
    feature_index: FeatureIndex | None,
    profile_valence: float,
) -> list[LivePick]:
    """Filter, dedupe and estimate the collected tracks, keeping their order."""
    seen_ids = {t.track_id for t in side_a}
    seen_keys = {key for t in side_a if _usable(key := dedup_key(t.artist, t.title))}
    picks: list[LivePick] = []
    for item in found:
        track = item.item.track
        key = dedup_key(track.artist, track.title)
        if not is_playable(track):
            continue
        if track.track_id in seen_ids or (_usable(key) and key in seen_keys):
            continue
        # Strict: any artist credited on the track that is on Side A excludes it.
        if intent is Intent.DEEP_CUT_DISCOVERY and credit_keys(track.artist) & side_a_keys:
            continue
        pick = _stand_in(
            item,
            _inferred_genres(item, vector_index, genre_profile),
            intent,
            genre_profile,
            vector_index,
            feature_index,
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
    languages: LanguagePool = ANY_LANGUAGE,
) -> LivePool:
    """The live pool for `intent`. It may be empty.

    A restricted `languages` pool adds language-oriented sources (see
    `app.recommender.language_sources`) and, for Plot Twist, ranks contrast
    genres tied to unselected languages below the others.

    The requests it plans never exceed `provider.requests_remaining`, so the
    request cap holds whatever the cache already knows. An empty pool means
    there was nothing usable: no Side A artist could be found, every lookup
    failed, or everything was filtered out.
    """
    intent = Intent(intent)
    if vector_index is None:
        return LivePool()
    plan = _Plan(provider.requests_remaining)
    side_a_keys = side_a_credit_keys(t.artist for t in side_a)
    contrast: list[str] = []
    if intent is Intent.PLOT_TWIST:
        contrast = choose_contrast_genres(profile["valence"], rng, languages)
        if not contrast:
            return LivePool()
        genre_calls = _plan_genre_sources(contrast, contrast, Context.CONTRAST, False, rng, plan)
        language_calls = _plan_language_sources(languages, genre_calls, False, rng, plan)
        genre_found, language_found = await asyncio.gather(
            _fetch_genre_sources(genre_calls, provider),
            _fetch_language_sources(language_calls, provider),
        )
        found = [*genre_found, *language_found]
    else:
        artists = side_a_artists(side_a, vector_index, feature_index)
        sampled = rng.sample(artists, min(artist_sample, len(artists)))
        found = await _collect_around_artists(
            intent, sampled, provider, rng, plan, side_a_keys, genre_profile, languages
        )
    picks = _build_picks(
        found,
        intent,
        side_a,
        side_a_keys,
        genre_profile,
        vector_index,
        feature_index,
        profile["valence"],
    )
    return LivePool(tuple(picks), tuple(contrast))
