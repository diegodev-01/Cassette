from typing import Any, ClassVar
from urllib.parse import quote

import httpx

from app.aggregator.base import (
    clean,
    first_or_none,
    get_json,
    normalize_items,
    or_none,
)
from app.config import Settings
from app.models.track import (
    Playback,
    PlaybackType,
    Source,
    Track,
    make_track_id,
)

# `GET https://api.audius.co` lists discovery hosts; it currently returns this
# same host, so it is used directly to save a round trip inside the 1.5-2s budget.
API_HOST = "https://api.audius.co"


class AudiusAdapter:
    source: ClassVar[Source] = Source.AUDIUS

    def __init__(
        self, settings: Settings | None = None, *, app_name: str | None = None
    ) -> None:
        # Either `settings` (the adapter list) or an explicit `app_name`
        # (live discovery, which only needs `parse`).
        self._app_name = app_name or (
            settings.audius_app_name if settings is not None else "mixtape-resurrection"
        )

    @property
    def app_name(self) -> str:
        return self._app_name

    @classmethod
    def enabled(cls, settings: Settings) -> bool:
        return True

    async def search(
        self, client: httpx.AsyncClient, query: str, limit: int
    ) -> list[Track]:
        payload = await get_json(
            client,
            f"{API_HOST}/v1/tracks/search",
            {"query": query, "limit": limit, "app_name": self._app_name},
        )
        return normalize_items(self.source, payload["data"], self.parse)

    async def lookup(
        self, client: httpx.AsyncClient, native_id: str
    ) -> Track | None:
        # `data` is one track object (a list for search). An unknown or
        # malformed ID answers HTTP 400 `{"error": "invalid trackId"}`, which
        # raises like any HTTP error.
        payload = await get_json(
            client,
            f"{API_HOST}/v1/tracks/{quote(native_id, safe='')}",
            {"app_name": self._app_name},
        )
        data = payload.get("data")
        if not isinstance(data, dict):
            return None
        return first_or_none(normalize_items(self.source, [data], self.parse))

    def parse(self, raw: dict[str, Any]) -> Track:
        track_id = clean(raw["id"])
        streamable = (
            raw.get("is_streamable", True)
            and not raw.get("is_delete", False)
            and not raw.get("is_unlisted", False)
            and (raw.get("access") or {}).get("stream", True)
        )
        url = (
            f"{API_HOST}/v1/tracks/{quote(track_id, safe='')}/stream"
            f"?app_name={quote(self._app_name, safe='')}"
            if streamable
            else None
        )
        artwork = raw.get("artwork") or {}
        return Track(
            track_id=make_track_id(Source.AUDIUS, track_id),
            source=Source.AUDIUS,
            title=clean(raw["title"]),
            artist=clean(raw["user"]["name"]),
            album_art_url=or_none(artwork.get("480x480") or artwork.get("150x150")),
            duration_sec=raw["duration"],
            playback=Playback(type=PlaybackType.STREAM, url=url),
            tags=[t for t in (or_none(raw.get("genre")), or_none(raw.get("mood"))) if t],
        )
