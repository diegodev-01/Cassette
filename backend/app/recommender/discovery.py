"""Catalog lookups that find fresh tracks for Side B (see design.md "Side B Engine").

The dataset is a closed list of rows. Discovery asks an external catalog for
tracks around the Side A artists instead: their top tracks, their related
artists' top tracks, and a genre chart. `DiscoveryProvider` is the seam the
Side B assembly depends on, and `DeezerDiscovery` is its only implementation.

Deezer answers these without credentials (checked live):

* `GET /search/artist?q=<name>&limit=n`: `data[]` with `id`, `name`, `nb_fan`.
* `GET /artist/{id}/related?limit=n`: `data[]` with `id`, `name`, `nb_fan`.
* `GET /artist/{id}/top?limit=n`: `data[]` of track objects (`id`, `title`,
  `duration`, `rank`, `preview`, `artist.name`, `album.cover_medium`).
* `GET /chart/{genre_id}/tracks?limit=n`: the same track shape.

Tracks are normalized with the Deezer adapter's own `parse`, so they are
ordinary `Track` objects (`dz_` IDs, `via Deezer`). Only playable ones are
kept. A track's `rank` (Deezer popularity, higher is more popular) is not part
of `Track`, so it travels next to it in `DiscoveredTrack`.

Failure policy is the aggregator's: every request goes through the shared
client under the per-source timeout, and any error, timeout, error payload or
malformed answer gives an empty result. Nothing is raised, and only the error
class is logged: httpx messages carry request URLs.
"""

import asyncio
import logging
from dataclasses import dataclass
from typing import Any, Protocol

import httpx

from app.aggregator.adapters.deezer import DeezerAdapter
from app.aggregator.base import get_json, normalize_items
from app.aggregator.dedup import is_playable
from app.dataset import FeatureIndex, enrich_tracks
from app.dataset.deezer_genres import DEEZER_GENRE_IDS
from app.models.track import Track
from app.recommender.index import artist_key

logger = logging.getLogger(__name__)

DEEZER_API = "https://api.deezer.com"

# Hard cap on HTTP requests of one provider instance (one Side B request).
MAX_DISCOVERY_REQUESTS = 12
# Requests in flight at once. A separate semaphore from the one that bounds
# candidate resolution (5): discovery only talks to one host, and its small
# budget keeps the total load on Deezer modest.
DISCOVERY_CONCURRENCY = 4

_ARTIST_SEARCH_LIMIT = 5
_MAX_LIMIT = 100


@dataclass(frozen=True)
class RelatedArtist:
    """An artist Deezer lists as related to another one."""

    id: str
    name: str
    nb_fan: int | None = None


@dataclass(frozen=True)
class DiscoveredTrack:
    """A playable track and its popularity `rank` (None when unknown).

    `rank` is Deezer's: an integer where a higher value means more popular.
    """

    track: Track
    rank: int | None = None


class DiscoveryProvider(Protocol):
    """External catalog lookups used to discover Side B tracks.

    Every method returns an empty result (None for `find_artist`) when the
    catalog fails, is slow, or has nothing. None of them raises.
    """

    async def find_artist(self, name: str) -> str | None:
        """The catalog ID of the artist called `name`, or None.

        Only an artist whose normalized name equals `name` normalized counts:
        a fuzzy hit would attach another artist's tracks to the Side A.
        """
        ...

    async def related_artists(self, artist_id: str, limit: int) -> list[RelatedArtist]: ...

    async def artist_top_tracks(
        self, artist_id: str, limit: int
    ) -> list[DiscoveredTrack]: ...

    async def genre_chart_tracks(
        self, genre: str, limit: int
    ) -> list[DiscoveredTrack]:
        """The chart of a canonical genre (`GENRE_PRIORS` key); [] for a genre without one."""
        ...


def _clamp(limit: int) -> int:
    return max(1, min(_MAX_LIMIT, limit))


def _rank_of(raw: Any) -> int | None:
    rank = raw.get("rank") if isinstance(raw, dict) else None
    if isinstance(rank, bool) or not isinstance(rank, (int, float)):
        return None
    return int(rank) if rank >= 0 else None


class DeezerDiscovery:
    """`DiscoveryProvider` over the public Deezer API.

    One instance serves one Side B request: it owns the request budget
    (`max_requests`) and the concurrency bound. Tracks are enriched with the
    dataset feature index, which rarely matches.
    """

    def __init__(
        self,
        client: httpx.AsyncClient,
        timeout: float,
        feature_index: FeatureIndex | None = None,
        *,
        max_requests: int = MAX_DISCOVERY_REQUESTS,
        concurrency: int = DISCOVERY_CONCURRENCY,
    ) -> None:
        self._client = client
        self._timeout = timeout
        self._feature_index = feature_index
        self._max_requests = max_requests
        self._semaphore = asyncio.Semaphore(concurrency)
        self._requests = 0

    @property
    def requests_made(self) -> int:
        return self._requests

    async def _get(self, path: str, params: dict[str, Any]) -> dict[str, Any] | None:
        """The JSON object of `GET path`, or None on any failure or an exhausted budget."""
        if self._requests >= self._max_requests:
            return None
        self._requests += 1
        try:
            async with self._semaphore:
                payload = await asyncio.wait_for(
                    get_json(self._client, DEEZER_API + path, params), self._timeout
                )
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - discovery must never fail a request
            logger.info("discovery: lookup skipped (%s)", type(exc).__name__)
            return None
        # Deezer reports quota and API errors with HTTP 200 and an `error` object.
        if not isinstance(payload, dict) or "error" in payload:
            logger.info("discovery: lookup skipped (error payload)")
            return None
        return payload

    @staticmethod
    def _items(payload: dict[str, Any] | None) -> list[dict[str, Any]]:
        data = payload.get("data") if payload is not None else None
        if not isinstance(data, list):
            return []
        return [item for item in data if isinstance(item, dict)]

    def _tracks(self, payload: dict[str, Any] | None) -> list[DiscoveredTrack]:
        """Playable tracks of a track list payload, in the catalog's order."""
        found: list[tuple[Track, int | None]] = []
        for raw in self._items(payload):
            parsed = normalize_items(DeezerAdapter.source, [raw], DeezerAdapter.parse)
            if parsed and is_playable(parsed[0]):
                found.append((parsed[0], _rank_of(raw)))
        tracks = [track for track, _ in found]
        if self._feature_index is not None:
            tracks = enrich_tracks(tracks, self._feature_index)
        return [
            DiscoveredTrack(track, rank)
            for track, (_, rank) in zip(tracks, found, strict=True)
        ]

    async def find_artist(self, name: str) -> str | None:
        if not name.strip():
            return None
        payload = await self._get(
            "/search/artist", {"q": name, "limit": _ARTIST_SEARCH_LIMIT}
        )
        wanted = artist_key(name)
        for item in self._items(payload):
            hit, ident = item.get("name"), item.get("id")
            if isinstance(hit, str) and ident is not None and artist_key(hit) == wanted:
                return str(ident)
        return None

    async def related_artists(self, artist_id: str, limit: int) -> list[RelatedArtist]:
        if not artist_id.isdigit():
            return []
        payload = await self._get(f"/artist/{artist_id}/related", {"limit": _clamp(limit)})
        related: list[RelatedArtist] = []
        for item in self._items(payload):
            ident, name = item.get("id"), item.get("name")
            if ident is None or not isinstance(name, str) or not name.strip():
                continue
            fans = item.get("nb_fan")
            related.append(
                RelatedArtist(
                    id=str(ident),
                    name=name.strip(),
                    nb_fan=fans if isinstance(fans, int) and not isinstance(fans, bool) else None,
                )
            )
        return related

    async def artist_top_tracks(
        self, artist_id: str, limit: int
    ) -> list[DiscoveredTrack]:
        if not artist_id.isdigit():
            return []
        payload = await self._get(f"/artist/{artist_id}/top", {"limit": _clamp(limit)})
        return self._tracks(payload)

    async def genre_chart_tracks(
        self, genre: str, limit: int
    ) -> list[DiscoveredTrack]:
        genre_id = DEEZER_GENRE_IDS.get(genre)
        if genre_id is None:
            return []
        payload = await self._get(f"/chart/{genre_id}/tracks", {"limit": _clamp(limit)})
        return self._tracks(payload)
