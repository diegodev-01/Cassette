from typing import Any, ClassVar

import httpx

from app.aggregator.base import SourceError, clean, get_json, normalize_items, or_none
from app.config import Settings
from app.models.track import (
    Playback,
    PlaybackType,
    Source,
    Track,
    make_track_id,
)

SEARCH_URL = "https://api.deezer.com/search"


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
