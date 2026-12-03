import re
from typing import Any, ClassVar
from urllib.parse import quote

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

TRACKS_URL = "https://api.soundcloud.com/tracks"

# `tag_list` is space separated; multi-word tags are double-quoted.
_TAG_RE = re.compile(r'"([^"]+)"|(\S+)')


class SoundCloudAdapter:
    source: ClassVar[Source] = Source.SOUNDCLOUD

    def __init__(self, settings: Settings) -> None:
        self._client_id: SecretStr | None = settings.soundcloud_client_id

    @classmethod
    def enabled(cls, settings: Settings) -> bool:
        return settings.soundcloud_client_id is not None

    async def search(
        self, client: httpx.AsyncClient, query: str, limit: int
    ) -> list[Track]:
        if self._client_id is None:
            raise SourceError("soundcloud not configured")
        payload = await get_json(
            client,
            TRACKS_URL,
            {
                "client_id": self._client_id.get_secret_value(),
                "q": query,
                "limit": limit,
                "access": "playable",
            },
        )
        return normalize_items(self.source, payload, self.parse)

    async def lookup(
        self, client: httpx.AsyncClient, native_id: str
    ) -> Track | None:
        # UNVERIFIED: no credentials were available to check this against the
        # live API. It assumes `GET /tracks/{id}` returns one track object
        # shaped like a search item. An unknown ID raises on HTTP 404.
        if self._client_id is None:
            raise SourceError("soundcloud not configured")
        payload = await get_json(
            client,
            f"{TRACKS_URL}/{quote(native_id, safe='')}",
            {"client_id": self._client_id.get_secret_value()},
        )
        return first_or_none(normalize_items(self.source, [payload], self.parse))

    @staticmethod
    def parse(raw: dict[str, Any]) -> Track:
        # Only a stream URL returned by the API is used. It is never built
        # from, or extended with, the client_id, so credentials cannot leak
        # into responses. Without a usable URL the aggregator discards it.
        usable = raw.get("streamable", True) and raw.get("access", "playable") == "playable"
        url = or_none(raw.get("stream_url")) if usable else None
        tags = [
            t
            for t in (
                or_none(raw.get("genre")),
                *(a or b for a, b in _TAG_RE.findall(raw.get("tag_list") or "")),
            )
            if t
        ]
        return Track(
            track_id=make_track_id(Source.SOUNDCLOUD, raw["id"]),
            source=Source.SOUNDCLOUD,
            title=clean(raw["title"]),
            artist=clean(raw["user"]["username"]),
            album_art_url=or_none(raw.get("artwork_url")),
            # `duration` is in milliseconds.
            duration_sec=round(raw["duration"] / 1000),
            playback=Playback(type=PlaybackType.STREAM, url=url),
            tags=tags,
        )
