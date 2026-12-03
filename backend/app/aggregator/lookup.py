"""Resolve track IDs to fresh playable tracks (`POST /tracks/resolve`).

Implements design.md "API Contracts". Each ID is looked up by its native ID
in its own source, so the result carries a freshly signed `playback.url`.

Only counts are logged. Never log IDs, URLs, exception messages or
credentials: httpx errors include request URLs, which can carry client IDs.
"""

import asyncio
import logging
import re
from collections import Counter
from collections.abc import Iterable, Sequence

import httpx

from app.aggregator.base import LookupAdapter, SourceAdapter
from app.aggregator.deadline import wait_until_deadline
from app.aggregator.dedup import is_playable
from app.config import Settings
from app.dataset import FeatureIndex, enrich_tracks
from app.models.track import TRACK_ID_PATTERN, Source, Track, parse_track_id

logger = logging.getLogger(__name__)

MAX_CONCURRENT_LOOKUPS = 5

# Sources with no lookup by design: Spotify is post-MVP and dataset rows have
# no playable URL.
_UNSUPPORTED = frozenset({Source.SPOTIFY, Source.DATASET})

_ID_RE = re.compile(TRACK_ID_PATTERN)


def unique_valid_ids(ids: Iterable[object]) -> list[str]:
    """Well-formed IDs without duplicates, in first-seen order."""
    seen: set[str] = set()
    result: list[str] = []
    for item in ids:
        if isinstance(item, str) and item not in seen and _ID_RE.fullmatch(item):
            seen.add(item)
            result.append(item)
    return result


def _lookup_adapters(
    adapters: Sequence[SourceAdapter], settings: Settings
) -> dict[Source, LookupAdapter]:
    """The first enabled adapter with `lookup` for each supported source."""
    found: dict[Source, LookupAdapter] = {}
    for adapter in adapters:
        if (
            adapter.source in _UNSUPPORTED
            or adapter.source in found
            or not isinstance(adapter, LookupAdapter)
            or not adapter.enabled(settings)
        ):
            continue
        found[adapter.source] = adapter
    return found


async def _lookup_one(
    adapter: LookupAdapter,
    client: httpx.AsyncClient,
    requested: str,
    native_id: str,
    semaphore: asyncio.Semaphore,
    timeout: float,
    stats: Counter[str],
) -> Track | None:
    """The playable track for `requested`, or None. Never raises.

    The per-source timeout starts once a slot is free, so waiting for the
    semaphore does not eat into it.
    """
    try:
        async with semaphore:
            track = await asyncio.wait_for(
                adapter.lookup(client, native_id), timeout
            )
    except asyncio.TimeoutError:
        stats["timed_out"] += 1
        return None
    except Exception:  # noqa: BLE001 - one bad source must not fail the request
        stats["failed"] += 1
        return None
    if track is None:
        stats["not_found"] += 1
    elif track.track_id != requested or not is_playable(track):
        # A source answering with another track is as useless as an
        # unplayable one: neither may reach the client under this ID.
        stats["rejected"] += 1
    else:
        return track
    return None


async def resolve_track_ids(
    ids: Iterable[str],
    adapters: Sequence[SourceAdapter],
    client: httpx.AsyncClient,
    settings: Settings,
    feature_index: FeatureIndex,
) -> list[Track]:
    """Fresh playable tracks for `ids`, in request order. Never raises.

    Invalid and duplicate IDs are dropped, keeping first-seen order. IDs of
    unsupported or unavailable sources, unknown IDs, unplayable tracks and
    failed or late lookups are omitted silently. Lookups run at most 5 at
    once under the per-source timeout, and whatever is still pending at the
    overall deadline is cancelled.
    """
    wanted = unique_valid_ids(ids)
    by_source = _lookup_adapters(adapters, settings)
    semaphore = asyncio.Semaphore(MAX_CONCURRENT_LOOKUPS)
    stats: Counter[str] = Counter()

    tasks: list[asyncio.Task[Track | None]] = []
    for track_id in wanted:
        source, native_id = parse_track_id(track_id)
        adapter = by_source.get(source)
        if adapter is None:
            stats["skipped"] += 1
            continue
        tasks.append(
            asyncio.create_task(
                _lookup_one(
                    adapter,
                    client,
                    track_id,
                    native_id,
                    semaphore,
                    settings.source_timeout_sec,
                    stats,
                )
            )
        )

    pending = await wait_until_deadline(tasks, settings.tracks_resolve_deadline_sec)

    # Tasks were created in request order, so the results are too.
    found = [
        track
        for task in tasks
        if not task.cancelled()
        and task.exception() is None
        and (track := task.result()) is not None
    ]
    logger.info(
        "tracks resolve: requested=%d resolved=%d skipped=%d not_found=%d "
        "failed=%d timed_out=%d rejected=%d deadline_pending=%d",
        len(wanted),
        len(found),
        stats["skipped"],
        stats["not_found"],
        stats["failed"],
        stats["timed_out"],
        stats["rejected"],
        pending,
    )
    return enrich_tracks(found, feature_index)
