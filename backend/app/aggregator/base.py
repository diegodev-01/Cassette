"""Adapter protocol and helpers shared by all source adapters."""

import logging
from collections.abc import Callable, Iterable
from typing import Any, ClassVar, Protocol, runtime_checkable

import httpx
from pydantic import ValidationError

from app.config import Settings
from app.models.track import Source, Track

logger = logging.getLogger(__name__)


class SourceAdapter(Protocol):
    source: ClassVar[Source]

    @classmethod
    def enabled(cls, settings: Settings) -> bool: ...

    async def search(
        self, client: httpx.AsyncClient, query: str, limit: int
    ) -> list[Track]: ...


@runtime_checkable
class LookupAdapter(Protocol):
    """An adapter that can fetch one track by its source-native ID.

    Used by `POST /tracks/resolve`. Like `search`, `lookup` raises on HTTP
    errors and error payloads. It returns None when the source answered but
    has no such track (or the item cannot be normalized).
    """

    source: ClassVar[Source]

    async def lookup(
        self, client: httpx.AsyncClient, native_id: str
    ) -> Track | None: ...


class SourceError(Exception):
    """The source answered 2xx but reported an error in the body."""


async def get_json(
    client: httpx.AsyncClient, url: str, params: dict[str, Any]
) -> Any:
    """GET `url` and return parsed JSON. Raises on any non-2xx status."""
    response = await client.get(url, params=params)
    response.raise_for_status()
    return response.json()


def normalize_items(
    source: Source, raw_items: Iterable[Any], parse: Callable[[Any], Track]
) -> list[Track]:
    """Parse each raw item, skipping individual failures.

    Only the source and the error class are logged: raw items and URLs may
    carry credentials.
    """
    tracks: list[Track] = []
    for raw in raw_items:
        try:
            tracks.append(parse(raw))
        except (ValidationError, KeyError, TypeError, ValueError, AttributeError) as exc:
            logger.debug("%s: skipped item (%s)", source.value, type(exc).__name__)
    return tracks


def first_or_none(tracks: list[Track]) -> Track | None:
    """The first normalized track, or None when there is none."""
    return tracks[0] if tracks else None


def clean(value: Any) -> str:
    """Return a stripped string for scalar `value`, or '' for None."""
    return "" if value is None else str(value).strip()


def or_none(value: Any) -> str | None:
    """Return a stripped non-empty string, else None."""
    return clean(value) or None
