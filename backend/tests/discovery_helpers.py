"""Shared fakes for the Side B discovery tests: a provider and a scripted RNG."""

import asyncio
import random

from test_engine import drow

from app.dataset import DatasetRow
from app.models.track import Playback, PlaybackType, Source, Track, make_track_id
from app.recommender.discovery import DiscoveredTrack, RelatedArtist

URL = "https://cdn.example.com/discovery.mp3"


def dtrack(
    native: str,
    artist: str,
    title: str,
    rank: int | None = 100_000,
    duration: int = 200,
) -> DiscoveredTrack:
    """A playable Deezer-style discovered track (`dz_<native>`)."""
    return DiscoveredTrack(
        Track(
            track_id=make_track_id(Source.DEEZER, native),
            source=Source.DEEZER,
            title=title,
            artist=artist,
            duration_sec=duration,
            playback=Playback(type=PlaybackType.PREVIEW, url=URL),
        ),
        rank,
    )


def related(ident: str, name: str) -> RelatedArtist:
    return RelatedArtist(id=ident, name=name, nb_fan=1000)


class ScriptedRandom(random.Random):
    """A deterministic `random.Random`.

    `randint` answers from `ints` (clamped to its bounds) and then with the
    upper bound. `sample` and `choice` take the first items, `randrange` gives
    0 and `choices` picks the first item. `calls` records which methods ran.
    """

    def __init__(self, ints: tuple[int, ...] = ()) -> None:
        super().__init__(0)
        self._ints = list(ints)
        self.calls: list[str] = []
        self.weights: list[list[float]] = []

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

    def choices(self, population, weights=None, *, cum_weights=None, k=1):  # type: ignore[override]
        self.calls.append("choices")
        self.weights.append(list(weights or []))
        return [population[0]] * k


class FakeProvider:
    """A `DiscoveryProvider` answering from dictionaries and recording calls.

    `artists`: name -> id. `related`: id -> related artists. `tops`: id ->
    tracks. `charts`: genre -> tracks.
    """

    def __init__(
        self,
        artists: dict[str, str] | None = None,
        related: dict[str, list[RelatedArtist]] | None = None,
        tops: dict[str, list[DiscoveredTrack]] | None = None,
        charts: dict[str, list[DiscoveredTrack]] | None = None,
        delay: float = 0.0,
        error: Exception | None = None,
    ) -> None:
        self.artists = artists or {}
        self.related = related or {}
        self.tops = tops or {}
        self.charts = charts or {}
        self.delay = delay
        self.error = error
        self.calls: list[tuple[str, str]] = []
        self.cancelled = 0

    async def _enter(self, kind: str, argument: str) -> None:
        self.calls.append((kind, argument))
        try:
            if self.delay:
                await asyncio.sleep(self.delay)
        except asyncio.CancelledError:
            self.cancelled += 1
            raise
        if self.error is not None:
            raise self.error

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
