from typing import Any, ClassVar

import httpx
from pydantic import SecretStr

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

TRACKS_URL = "https://api.jamendo.com/v3.0/tracks/"


class JamendoAdapter:
    source: ClassVar[Source] = Source.JAMENDO

    def __init__(self, settings: Settings) -> None:
        self._client_id: SecretStr | None = settings.jamendo_client_id

    @classmethod
    def enabled(cls, settings: Settings) -> bool:
        return settings.jamendo_client_id is not None

    async def search(
        self, client: httpx.AsyncClient, query: str, limit: int
    ) -> list[Track]:
        if self._client_id is None:
            raise SourceError("jamendo not configured")
        payload = await get_json(
            client,
            TRACKS_URL,
            {
                "client_id": self._client_id.get_secret_value(),
                "format": "json",
                "limit": limit,
                "search": query,
                "include": "musicinfo",
            },
        )
        # Jamendo reports errors with HTTP 200 and `headers.status == "failed"`.
        if (payload.get("headers") or {}).get("status") != "success":
            raise SourceError("jamendo error payload")
        return normalize_items(self.source, payload["results"], self.parse)

    async def lookup(
        self, client: httpx.AsyncClient, native_id: str
    ) -> Track | None:
        # UNVERIFIED: no credentials were available to check this against the
        # live API. It assumes the documented `id` filter of `/tracks/`
        # returns the same envelope and item shape as the search above, with
        # an empty `results` list for an unknown ID. httpx percent-encodes the
        # query value.
        if self._client_id is None:
            raise SourceError("jamendo not configured")
        payload = await get_json(
            client,
            TRACKS_URL,
            {
                "client_id": self._client_id.get_secret_value(),
                "format": "json",
                "id": native_id,
                "include": "musicinfo",
            },
        )
        if (payload.get("headers") or {}).get("status") != "success":
            raise SourceError("jamendo error payload")
        return first_or_none(
            normalize_items(self.source, payload["results"], self.parse)
        )

    @staticmethod
    def parse(raw: dict[str, Any]) -> Track:
        tags_info = ((raw.get("musicinfo") or {}).get("tags")) or {}
        tags = [
            t
            for key in ("genres", "vartags")
            for t in (or_none(v) for v in tags_info.get(key) or [])
            if t
        ]
        return Track(
            track_id=make_track_id(Source.JAMENDO, raw["id"]),
            source=Source.JAMENDO,
            title=clean(raw["name"]),
            artist=clean(raw["artist_name"]),
            album_art_url=or_none(raw.get("image")),
            duration_sec=raw["duration"],
            playback=Playback(type=PlaybackType.STREAM, url=or_none(raw.get("audio"))),
            tags=tags,
        )
