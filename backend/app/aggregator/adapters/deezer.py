from typing import Any, ClassVar
from urllib.parse import quote

import httpx

from app.aggregator.base import (
    SourceError,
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

SEARCH_URL = "https://api.deezer.com/search"
TRACK_URL = "https://api.deezer.com/track/"

# Error code of `{"error": {"type": "DataException", "code": 800}}`, returned
# with HTTP 200 for an unknown track ID (checked live).
_NO_DATA_CODE = 800


class DeezerAdapter:
    source: ClassVar[Source] = Source.DEEZER

    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    @classmethod
    def enabled(cls, settings: Settings) -> bool:
        return True

    async def search(
        self, client: httpx.AsyncClient, query: str, limit: int
    ) -> list[Track]:
        payload = await get_json(client, SEARCH_URL, {"q": query, "limit": limit})
        # Deezer reports quota/API errors with HTTP 200 and an `error` object.
        if "error" in payload:
            raise SourceError("deezer error payload")
        return normalize_items(self.source, payload["data"], self.parse)

    async def lookup(
        self, client: httpx.AsyncClient, native_id: str
    ) -> Track | None:
        payload = await get_json(client, TRACK_URL + quote(native_id, safe=""), {})
        error = payload.get("error")
        if error:
            if isinstance(error, dict) and error.get("code") == _NO_DATA_CODE:
                return None
            raise SourceError("deezer error payload")
        # The response is one track object shaped like a search item, with a
        # fresh signed `preview` URL.
        return first_or_none(normalize_items(self.source, [payload], self.parse))

    @staticmethod
    def parse(raw: dict[str, Any]) -> Track:
        album = raw.get("album") or {}
        return Track(
            track_id=make_track_id(Source.DEEZER, raw["id"]),
            source=Source.DEEZER,
            title=clean(raw["title"]),
            artist=clean(raw["artist"]["name"]),
            album_art_url=or_none(album.get("cover_medium")),
            # `duration` is the full length; `preview` is a 30s clip.
            duration_sec=raw["duration"],
            playback=Playback(
                type=PlaybackType.PREVIEW, url=or_none(raw.get("preview"))
            ),
        )
