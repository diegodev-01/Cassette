"""Shared fakes for the live Side B tests: a provider and a scripted RNG."""

import asyncio
import random
from collections import Counter

from test_engine import drow

from app.dataset import DatasetRow
from app.models.track import Playback, PlaybackType, Source, Track, make_track_id
from app.recommender.discovery import DiscoveredTrack, RelatedArtist

URL = "https://cdn.example.com/live.mp3"


def dtrack(
    native: str,
    artist: str,
    title: str,
    rank: int | None = 100_000,
    duration: int = 200,
    source: Source = Source.DEEZER,
    tags: list[str] | None = None,
    bpm: float | None = None,
) -> DiscoveredTrack:
    """A playable discovered track (`dz_<native>` unless another `source`).

    `bpm` is the raw Audius BPM a discovered track may carry.
    """
    return DiscoveredTrack(
        Track(
            track_id=make_track_id(source, native),
            source=source,
            title=title,
            artist=artist,
            duration_sec=duration,
            playback=Playback(
                type=PlaybackType.STREAM if source is Source.AUDIUS else PlaybackType.PREVIEW,
                url=URL,
            ),
            tags=tags or [],
        ),
        rank,
        bpm,
    )


def related(ident: str, name: str) -> RelatedArtist:
    return RelatedArtist(id=ident, name=name, nb_fan=1000)


class ScriptedRandom(random.Random):
    """A deterministic `random.Random`.

    `randint` answers from `ints` (clamped to its bounds) and then with the
    upper bound. `sample` and `choice` take the first items, `randrange` gives
    0 and `choices` picks the first item. `random` is the seeded base one, so
    weighted draws stay reproducible. `calls` records which methods ran.
    """

    def __init__(self, ints: tuple[int, ...] = ()) -> None:
        super().__init__(0)
        self._ints = list(ints)
        self.calls: list[str] = []

    def randint(self, a: int, b: int) -> int:
        self.calls.append("randint")
        return max(a, min(b, self._ints.pop(0))) if self._ints else b

    def sample(self, population, k, *, counts=None):  # type: ignore[override]
        self.calls.append("sample")
        return list(population)[:k]

    def choice(self, seq):  # type: ignore[override]
        self.calls.append("choice")
        return seq[0]

    def randrange(self, *args, **kwargs):  # type: ignore[override]
        self.calls.append("randrange")
        return 0


class FakeProvider:
    """A `DiscoveryProvider` answering from dictionaries and recording calls.

    `artists`: name -> id. `related`: id -> related artists. `tops`: id ->
    tracks. `charts`: genre -> Deezer chart tracks. `trending`: genre ->
    Audius trending tracks. `itunes`: artist name -> iTunes tracks. `terms`:
    iTunes genre term -> tracks (the language-oriented source).

    It keeps the provider contract the real one has: `requests_made` counts
    calls that were not served by `cache` (a set of call keys that were already
    answered), `cache_hits` counts those that were, and `failures` is what the
    test sets in `fail` (kind -> how many lookups to report as failed).
    """

    def __init__(
        self,
        artists: dict[str, str] | None = None,
        related: dict[str, list[RelatedArtist]] | None = None,
        tops: dict[str, list[DiscoveredTrack]] | None = None,
        charts: dict[str, list[DiscoveredTrack]] | None = None,
        trending: dict[str, list[DiscoveredTrack]] | None = None,
        itunes: dict[str, list[DiscoveredTrack]] | None = None,
        terms: dict[str, list[DiscoveredTrack]] | None = None,
        delay: float = 0.0,
        error: Exception | None = None,
        cap: int = 20,
        fail: dict[str, int] | None = None,
        warm: set[tuple[str, str]] | None = None,
    ) -> None:
        self.artists = artists or {}
        self.related = related or {}
        self.tops = tops or {}
        self.charts = charts or {}
        self.trending = trending or {}
        self.itunes = itunes or {}
        self.terms = terms or {}
        self.delay = delay
        self.error = error
        self.cap = cap
        self._fail = Counter(fail or {})
        self.warm = set(warm or ())
        self.calls: list[tuple[str, str]] = []
        self.cancelled = 0
        self._made = 0
        self._hits = 0

    # -- contract ---------------------------------------------------------

    @property
    def requests_made(self) -> int:
        return self._made

    @property
    def requests_remaining(self) -> int:
        return max(0, self.cap - self._made)

    @property
    def cache_hits(self) -> int:
        return self._hits

    @property
    def failures(self) -> Counter[str]:
        return Counter(self._fail)

    async def _enter(self, kind: str, argument: str) -> None:
        self.calls.append((kind, argument))
        if (kind, argument) in self.warm:
            self._hits += 1
            return
        self.warm.add((kind, argument))
        self._made += 1
        try:
            if self.delay:
                await asyncio.sleep(self.delay)
        except asyncio.CancelledError:
            self.cancelled += 1
            raise
        if self.error is not None:
            raise self.error

    # -- lookups ----------------------------------------------------------

    async def find_artist(self, name: str) -> str | None:
        await self._enter("find", name)
        return self.artists.get(name)

    async def related_artists(self, artist_id: str, limit: int) -> list[RelatedArtist]:
        await self._enter("related", artist_id)
        return list(self.related.get(artist_id, []))

    async def artist_top_tracks(self, artist_id: str, limit: int) -> list[DiscoveredTrack]:
        await self._enter("top", artist_id)
        return list(self.tops.get(artist_id, []))

    async def genre_chart_tracks(self, genre: str, limit: int) -> list[DiscoveredTrack]:
        await self._enter("chart", genre)
        return list(self.charts.get(genre, []))

    async def genre_trending(
        self, genre: str, limit: int, window: str = "week"
    ) -> list[DiscoveredTrack]:
        await self._enter("trending", genre)
        return list(self.trending.get(genre, []))

    async def artist_tracks(self, name: str, limit: int) -> list[DiscoveredTrack]:
        await self._enter("itunes", name)
        return list(self.itunes.get(name, []))

    async def genre_term_tracks(
        self, term: str, limit: int, country: str | None = None
    ) -> list[DiscoveredTrack]:
        await self._enter("term", term)
        return list(self.terms.get(term, []))

    def kinds(self) -> Counter[str]:
        """How many calls of each kind were made."""
        return Counter(kind for kind, _ in self.calls)


def metal_rows() -> list[DatasetRow]:
    """Five metal rows by other artists, tempos 130 to 138."""
    return [
        drow(
            f"m{i}",
            artist=f"Metal {chr(64 + i)}",
            tags=["metal"],
            energy=0.9,
            valence=0.3,
            tempo=130.0 + 2 * (i - 1),
        )
        for i in range(1, 6)
    ]
