"""Live catalog lookups that find tracks for Side B (see design.md "Side B Engine").

The dataset is a closed list of rows. Live discovery asks external catalogs for
tracks around the Side A artists instead: their top tracks, their related
artists' top tracks, genre charts, and an artist's tracks on other catalogs.
`DiscoveryProvider` is the seam the Side B assembly depends on, and
`LiveDiscovery` is its only implementation. Three sources, all keyless
(checked live):

* Deezer: artists, related artists, top tracks and genre charts.
* Audius: trending tracks of a genre (`GET /v1/tracks/trending?genre=`), with
  their `bpm` when the artist set one (it is often null). It
  also has `/v1/users/search`, `/v1/users/{id}/related` and
  `/v1/users/{id}/tracks`, but a name search returns fan accounts that share
  the name (four "Slipknot" users), so an artist cannot be identified safely.
  Only the genre list is used.
* iTunes: an artist's songs (`GET /search?term=<artist>&entity=song`
  `&attribute=artistTerm`). It has no related artists and no charts, and it
  returns collaborations and namesakes, so results are kept only when the
  artist is credited on the track. It also answers a genre term
  (`attribute=genreTerm`, optionally one storefront `country`), which the
  language pool uses (`genre_term_tracks`, checked live: "reggaeton",
  "sertanejo", "k-pop", "chanson" in `fr`, "schlager" in `de` return relevant,
  playable songs).

Deezer answers these without credentials (checked live):

* `GET /search/artist?q=<name>&limit=n`: `data[]` with `id`, `name`, `nb_fan`.
* `GET /artist/{id}/related?limit=n`: `data[]` with `id`, `name`, `nb_fan`.
* `GET /artist/{id}/top?limit=n`: `data[]` of track objects (`id`, `title`,
  `duration`, `rank`, `preview`, `artist.name`, `album.cover_medium`).
* `GET /chart/{genre_id}/tracks?limit=n`: the same track shape (up to 100).

Tracks are normalized with the Deezer adapter's own `parse`, so they are
ordinary `Track` objects (`dz_` IDs, `via Deezer`). Only playable ones are
kept. A track's popularity is not part of `Track`, so it travels next to it in
`DiscoveredTrack.rank`: the Deezer `rank`, or the Audius `play_count`. Higher
means more popular in both, and they are only compared within one source.
iTunes has no popularity (None).

Failure policy is the aggregator's: every request goes through the shared
client under the per-source timeout, and any error, timeout, error payload or
malformed answer gives an empty result. Nothing is raised, and only the error
class is logged: httpx messages carry request URLs.

With a `LiveCache`, each lookup is cached by its arguments. Only successful
answers are stored, so a failure is retried by the next request. A cache hit
makes no HTTP request and does not count toward `max_requests`. The provider
also tallies failures by kind (`timeout`, `rate_limited`, `error`), which the
Side B assembly turns into a fallback reason.
"""

import asyncio
import logging
import math
from collections import Counter
from collections.abc import Awaitable, Callable, Hashable
from dataclasses import dataclass
from typing import Any, Protocol, TypeVar

import httpx

from app.aggregator.adapters.audius import API_HOST as AUDIUS_API
from app.aggregator.adapters.audius import AudiusAdapter
from app.aggregator.adapters.deezer import DeezerAdapter
from app.aggregator.adapters.itunes import SEARCH_URL as ITUNES_SEARCH_URL
from app.aggregator.adapters.itunes import ITunesAdapter
from app.aggregator.base import get_json, normalize_items
from app.aggregator.dedup import is_playable
from app.dataset import FeatureIndex, enrich_tracks
from app.dataset.deezer_genres import DEEZER_GENRE_IDS, DEEZER_REGIONAL_CHARTS
from app.models.track import Track
from app.recommender.index import artist_key, credit_keys
from app.recommender.live_cache import LiveCache

logger = logging.getLogger(__name__)

T = TypeVar("T")

DEEZER_API = "https://api.deezer.com"

# Hard cap on HTTP requests of one provider instance (one Side B request).
MAX_DISCOVERY_REQUESTS = 20
# Requests in flight at once. A separate semaphore from the one that bounds
# candidate resolution (5): discovery only talks to one host, and its small
# budget keeps the total load on Deezer modest.
DISCOVERY_CONCURRENCY = 4

_ARTIST_SEARCH_LIMIT = 5
_MAX_LIMIT = 100

# Canonical genre -> Audius genre name, for `GET /v1/tracks/trending?genre=`.
# All of them were checked live and return streamable tracks.
AUDIUS_GENRES: dict[str, str] = {
    "metal": "Metal",
    "rock": "Rock",
    "alternative": "Alternative",
    "pop": "Pop",
    "electronic": "Electronic",
    "hip-hop": "Hip-Hop/Rap",
    "r&b": "R&B/Soul",
    "jazz": "Jazz",
    "classical": "Classical",
    "reggae": "Reggae",
    "latin": "Latin",
    "folk": "Folk",
    "acoustic": "Acoustic",
    "ambient": "Ambient",
}
# Audius trending windows. The pool picks one at random, for variety.
AUDIUS_WINDOWS: tuple[str, ...] = ("week", "month", "allTime")


@dataclass(frozen=True)
class RelatedArtist:
    """An artist Deezer lists as related to another one."""

    id: str
    name: str
    nb_fan: int | None = None


@dataclass(frozen=True)
class DiscoveredTrack:
    """A playable track, its popularity `rank` and its measured `bpm`.

    `rank` is None when unknown. It is the Deezer `rank` or the Audius play
    count, where a higher value means more popular. `bpm` is the raw tempo an
    Audius track reports (None when absent or not positive). It is not
    corrected here: see `app.dataset.heuristics.resolve_tempo`.
    """

    track: Track
    rank: int | None = None
    bpm: float | None = None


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
        """The Deezer chart of a canonical genre (`GENRE_PRIORS` key) or of a
        regional chart (`DEEZER_REGIONAL_CHARTS` key); [] for a name without one."""
        ...

    async def genre_trending(
        self, genre: str, limit: int, window: str
    ) -> list[DiscoveredTrack]:
        """Audius trending tracks of a canonical genre in a window; [] for a genre it lacks."""
        ...

    async def artist_tracks(self, name: str, limit: int) -> list[DiscoveredTrack]:
        """iTunes songs credited to the artist `name` (no popularity)."""
        ...

    async def genre_term_tracks(
        self, term: str, limit: int, country: str | None = None
    ) -> list[DiscoveredTrack]:
        """iTunes songs whose genre matches `term` (no popularity), optionally in
        the storefront of `country` (two letters). Language-oriented source."""
        ...

    @property
    def requests_remaining(self) -> int:
        """Real requests still allowed (cache hits never use any)."""
        ...

    @property
    def requests_made(self) -> int: ...

    @property
    def cache_hits(self) -> int: ...

    @property
    def failures(self) -> Counter[str]:
        """Upstream failures so far, by kind (`timeout`, `rate_limited`, `error`)."""
        ...


def _clamp(limit: int) -> int:
    return max(1, min(_MAX_LIMIT, limit))


def _plays_of(raw: Any) -> int | None:
    """The Audius `play_count`, or None."""
    plays = raw.get("play_count") if isinstance(raw, dict) else None
    if isinstance(plays, bool) or not isinstance(plays, (int, float)):
        return None
    return int(plays) if plays >= 0 else None


def _bpm_of(raw: Any) -> float | None:
    """The Audius `bpm` when it is a positive finite number, else None."""
    bpm = raw.get("bpm") if isinstance(raw, dict) else None
    if isinstance(bpm, bool) or not isinstance(bpm, (int, float)):
        return None
    return float(bpm) if math.isfinite(bpm) and bpm > 0 else None


def _rank_of(raw: Any) -> int | None:
    rank = raw.get("rank") if isinstance(raw, dict) else None
    if isinstance(rank, bool) or not isinstance(rank, (int, float)):
        return None
    return int(rank) if rank >= 0 else None


# Deezer reports quota errors with HTTP 200 and `{"error": {"code": 4}}`.
_DEEZER_QUOTA_CODE = 4

KIND_TIMEOUT = "timeout"
KIND_RATE_LIMITED = "rate_limited"
KIND_ERROR = "error"
# Not an upstream failure: the request cap was reached, so nothing was asked.
KIND_BUDGET = "budget"


class LookupFailure(Exception):
    """A lookup that did not produce an answer. `kind` says why.

    Raised inside a fetch so that `LiveCache` never stores it, and turned into
    an empty result at the provider boundary.
    """

    def __init__(self, kind: str) -> None:
        super().__init__(kind)
        self.kind = kind


class LiveDiscovery:
    """`DiscoveryProvider` over the public Deezer, Audius and iTunes APIs.

    One instance serves one Side B request: it owns the request budget
    (`max_requests`) and the concurrency bound. Tracks are enriched with the
    dataset feature index, which rarely matches.

    With a shared `cache`, answers are reused across requests. Only a real HTTP
    request counts toward `max_requests`: a cache hit, or a lookup that joins
    one already in flight, is free.
    """

    def __init__(
        self,
        client: httpx.AsyncClient,
        timeout: float,
        feature_index: FeatureIndex | None = None,
        *,
        max_requests: int = MAX_DISCOVERY_REQUESTS,
        concurrency: int = DISCOVERY_CONCURRENCY,
        cache: LiveCache | None = None,
        audius_app_name: str = "mixtape-resurrection",
    ) -> None:
        self._audius = AudiusAdapter(app_name=audius_app_name)
        self._client = client
        self._timeout = timeout
        self._feature_index = feature_index
        self._max_requests = max_requests
        self._semaphore = asyncio.Semaphore(concurrency)
        self._cache = cache
        self._requests = 0
        self._cache_hits = 0
        self._failures: Counter[str] = Counter()

    @property
    def requests_made(self) -> int:
        """HTTP requests made (cache hits excluded)."""
        return self._requests

    @property
    def requests_remaining(self) -> int:
        return max(0, self._max_requests - self._requests)

    @property
    def cache_hits(self) -> int:
        return self._cache_hits

    @property
    def failures(self) -> Counter[str]:
        """Upstream failures so far, by kind (`timeout`, `rate_limited`, `error`)."""
        return Counter(self._failures)

    async def _lookup(
        self, key: Hashable, fetch: Callable[[], Awaitable[T]], default: T
    ) -> T:
        """`fetch()` through the cache. Any failure gives `default`.

        A failure is tallied by kind and never cached.
        """
        try:
            if self._cache is None:
                return await fetch()
            value, served = await self._cache.get_or_fetch(key, fetch)
        except asyncio.CancelledError:
            raise
        except LookupFailure as failure:
            if failure.kind != KIND_BUDGET:
                self._failures[failure.kind] += 1
            return default
        except Exception as exc:  # noqa: BLE001 - discovery must never fail a request
            self._failures[KIND_ERROR] += 1
            logger.info("discovery: lookup skipped (%s)", type(exc).__name__)
            return default
        if served:
            self._cache_hits += 1
        return value

    async def _get(self, url: str, params: dict[str, Any]) -> dict[str, Any]:
        """The JSON object of `GET url`. Raises `LookupFailure` otherwise.

        The request cap is checked here, so only real requests are counted.
        """
        if self._requests >= self._max_requests:
            raise LookupFailure(KIND_BUDGET)
        self._requests += 1
        try:
            async with self._semaphore:
                payload = await asyncio.wait_for(
                    get_json(self._client, url, params), self._timeout
                )
        except asyncio.CancelledError:
            raise
        except (asyncio.TimeoutError, httpx.TimeoutException):
            logger.info("discovery: lookup skipped (timeout)")
            raise LookupFailure(KIND_TIMEOUT) from None
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            logger.info("discovery: lookup skipped (HTTP %s)", status)
            # 429 everywhere. iTunes throttles with 403.
            limited = status == 429 or (status == 403 and url.startswith(ITUNES_SEARCH_URL))
            raise LookupFailure(KIND_RATE_LIMITED if limited else KIND_ERROR) from None
        except Exception as exc:  # noqa: BLE001 - discovery must never fail a request
            logger.info("discovery: lookup skipped (%s)", type(exc).__name__)
            raise LookupFailure(KIND_ERROR) from None
        if not isinstance(payload, dict):
            logger.info("discovery: lookup skipped (malformed answer)")
            raise LookupFailure(KIND_ERROR)
        # Deezer reports quota and API errors with HTTP 200 and an `error` object.
        if "error" in payload:
            error = payload["error"]
            quota = isinstance(error, dict) and error.get("code") == _DEEZER_QUOTA_CODE
            logger.info("discovery: lookup skipped (error payload)")
            raise LookupFailure(KIND_RATE_LIMITED if quota else KIND_ERROR)
        return payload

    @staticmethod
    def _items(payload: dict[str, Any], key: str = "data") -> list[dict[str, Any]]:
        data = payload.get(key)
        if not isinstance(data, list):
            # A list answer without `data` is malformed, not empty: not cached.
            raise LookupFailure(KIND_ERROR)
        return [item for item in data if isinstance(item, dict)]

    def _parse_tracks(
        self,
        payload: dict[str, Any],
        parser: Any = DeezerAdapter,
        key: str = "data",
        popularity: Callable[[Any], int | None] = _rank_of,
        tempo: Callable[[Any], float | None] | None = None,
    ) -> tuple[DiscoveredTrack, ...]:
        """Playable tracks of a track list payload, in the catalog's order.

        `parser` is the source adapter (its `source` and `parse`). Not
        enriched: the cache is shared, and the feature index belongs to the
        caller (see `_enrich`).
        """
        found: list[DiscoveredTrack] = []
        for raw in self._items(payload, key):
            parsed = normalize_items(parser.source, [raw], parser.parse)
            if parsed and is_playable(parsed[0]):
                found.append(
                    DiscoveredTrack(
                        parsed[0], popularity(raw), tempo(raw) if tempo is not None else None
                    )
                )
        return tuple(found)

    def _enrich(self, found: tuple[DiscoveredTrack, ...]) -> list[DiscoveredTrack]:
        if self._feature_index is None or not found:
            return list(found)
        tracks = enrich_tracks([d.track for d in found], self._feature_index)
        return [
            DiscoveredTrack(track, d.rank, d.bpm)
            for track, d in zip(tracks, found, strict=True)
        ]

    async def find_artist(self, name: str) -> str | None:
        if not name.strip():
            return None
        wanted = artist_key(name)

        async def fetch() -> str | None:
            payload = await self._get(
                DEEZER_API + "/search/artist", {"q": name, "limit": _ARTIST_SEARCH_LIMIT}
            )
            for item in self._items(payload):
                hit, ident = item.get("name"), item.get("id")
                if isinstance(hit, str) and ident is not None and artist_key(hit) == wanted:
                    return str(ident)
            return None

        return await self._lookup(("deezer", "find_artist", wanted), fetch, None)

    async def related_artists(self, artist_id: str, limit: int) -> list[RelatedArtist]:
        if not artist_id.isdigit():
            return []
        limit = _clamp(limit)

        async def fetch() -> tuple[RelatedArtist, ...]:
            payload = await self._get(DEEZER_API + f"/artist/{artist_id}/related", {"limit": limit})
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
                        nb_fan=fans
                        if isinstance(fans, int) and not isinstance(fans, bool)
                        else None,
                    )
                )
            return tuple(related)

        found = await self._lookup(("deezer", "related", artist_id, limit), fetch, ())
        return list(found)

    async def artist_top_tracks(
        self, artist_id: str, limit: int
    ) -> list[DiscoveredTrack]:
        if not artist_id.isdigit():
            return []
        limit = _clamp(limit)

        async def fetch() -> tuple[DiscoveredTrack, ...]:
            payload = await self._get(DEEZER_API + f"/artist/{artist_id}/top", {"limit": limit})
            return self._parse_tracks(payload)

        found = await self._lookup(("deezer", "top", artist_id, limit), fetch, ())
        return self._enrich(found)

    async def genre_chart_tracks(
        self, genre: str, limit: int
    ) -> list[DiscoveredTrack]:
        genre_id = DEEZER_GENRE_IDS.get(genre) or DEEZER_REGIONAL_CHARTS.get(genre)
        if genre_id is None:
            return []
        limit = _clamp(limit)

        async def fetch() -> tuple[DiscoveredTrack, ...]:
            payload = await self._get(DEEZER_API + f"/chart/{genre_id}/tracks", {"limit": limit})
            return self._parse_tracks(payload)

        found = await self._lookup(("deezer", "chart", genre_id, limit), fetch, ())
        return self._enrich(found)

    async def genre_trending(
        self, genre: str, limit: int, window: str = "week"
    ) -> list[DiscoveredTrack]:
        audius_genre = AUDIUS_GENRES.get(genre)
        if audius_genre is None or window not in AUDIUS_WINDOWS:
            return []
        limit = _clamp(limit)

        async def fetch() -> tuple[DiscoveredTrack, ...]:
            payload = await self._get(
                f"{AUDIUS_API}/v1/tracks/trending",
                {
                    "genre": audius_genre,
                    "time": window,
                    "limit": limit,
                    "app_name": self._audius.app_name,
                },
            )
            return self._parse_tracks(
                payload, self._audius, popularity=_plays_of, tempo=_bpm_of
            )

        found = await self._lookup(("audius", "trending", audius_genre, window, limit), fetch, ())
        return self._enrich(found)

    async def artist_tracks(self, name: str, limit: int) -> list[DiscoveredTrack]:
        if not name.strip():
            return []
        wanted = artist_key(name)
        limit = _clamp(limit)

        async def fetch() -> tuple[DiscoveredTrack, ...]:
            payload = await self._get(
                ITUNES_SEARCH_URL,
                {
                    "term": name,
                    "media": "music",
                    "entity": "song",
                    "attribute": "artistTerm",
                    "limit": limit,
                },
            )
            found = self._parse_tracks(
                payload, ITunesAdapter, "results", popularity=lambda raw: None
            )
            # The term also matches collaborations and namesakes: keep a track
            # only when the artist is credited on it.
            return tuple(d for d in found if wanted in credit_keys(d.track.artist))

        found = await self._lookup(("itunes", "artist_tracks", wanted, limit), fetch, ())
        return self._enrich(found)

    async def genre_term_tracks(
        self, term: str, limit: int, country: str | None = None
    ) -> list[DiscoveredTrack]:
        term = term.strip()
        store = country.strip().lower() if country else ""
        if not term or (store and not (len(store) == 2 and store.isalpha())):
            return []
        limit = _clamp(limit)

        async def fetch() -> tuple[DiscoveredTrack, ...]:
            params: dict[str, Any] = {
                "term": term,
                "media": "music",
                "entity": "song",
                "attribute": "genreTerm",
                "limit": limit,
            }
            if store:
                params["country"] = store
            payload = await self._get(ITUNES_SEARCH_URL, params)
            return self._parse_tracks(
                payload, ITunesAdapter, "results", popularity=lambda raw: None
            )

        found = await self._lookup(
            ("itunes", "genre_term", term.casefold(), store, limit), fetch, ()
        )
        return self._enrich(found)
