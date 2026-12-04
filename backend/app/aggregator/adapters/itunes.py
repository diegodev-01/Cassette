from typing import Any, ClassVar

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

SEARCH_URL = "https://itunes.apple.com/search"
LOOKUP_URL = "https://itunes.apple.com/lookup"


class ITunesAdapter:
    source: ClassVar[Source] = Source.ITUNES

    def __init__(self, settings: Settings) -> None:
        self._settings = settings

    @classmethod
    def enabled(cls, settings: Settings) -> bool:
        return True

    async def search(
        self, client: httpx.AsyncClient, query: str, limit: int
    ) -> list[Track]:
        payload = await get_json(
            client,
            SEARCH_URL,
            {"term": query, "media": "music", "entity": "song", "limit": limit},
        )
        return normalize_items(self.source, payload["results"], self.parse)

    async def lookup(
        self, client: httpx.AsyncClient, native_id: str
    ) -> Track | None:
        # An unknown ID answers 200 with `{"resultCount": 0, "results": []}`.
        # An ID of another kind (artist, album) has no `trackId` and is
        # skipped by `parse`. httpx percent-encodes the query value.
        payload = await get_json(client, LOOKUP_URL, {"id": native_id})
        return first_or_none(
            normalize_items(self.source, payload["results"], self.parse)
        )

    @staticmethod
    def parse(raw: dict[str, Any]) -> Track:
        genre = or_none(raw.get("primaryGenreName"))
        return Track(
            track_id=make_track_id(Source.ITUNES, raw["trackId"]),
            source=Source.ITUNES,
            title=clean(raw["trackName"]),
            artist=clean(raw["artistName"]),
            album_art_url=or_none(raw.get("artworkUrl100")),
            # `trackTimeMillis` is the full length; `previewUrl` is a 30s clip.
            duration_sec=round(raw["trackTimeMillis"] / 1000),
            playback=Playback(
                type=PlaybackType.PREVIEW, url=or_none(raw.get("previewUrl"))
            ),
            tags=[genre] if genre else [],
        )
