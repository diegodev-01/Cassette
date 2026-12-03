import asyncio
import logging
from collections.abc import Sequence

import httpx

from app.aggregator.base import SourceAdapter
from app.aggregator.dedup import merge_results
from app.models.track import Source, Track

logger = logging.getLogger(__name__)


async def _query_source(
    adapter: SourceAdapter,
    client: httpx.AsyncClient,
    query: str,
    limit: int,
    timeout: float,
) -> list[Track]:
    """Query one source. Any failure yields an empty list (silent skip).

    Only the source name and the error class are logged: exception messages
    from httpx include request URLs, which can carry credentials.
    """
    name = adapter.source.value
    try:
        return await asyncio.wait_for(adapter.search(client, query, limit), timeout)
    except asyncio.TimeoutError:
        logger.info("%s: skipped (timeout)", name)
    except httpx.HTTPStatusError as exc:
        logger.info("%s: skipped (HTTP %s)", name, exc.response.status_code)
    except Exception as exc:  # noqa: BLE001 - one bad source must not fail the search
        logger.info("%s: skipped (%s)", name, type(exc).__name__)
    return []


async def aggregate(
    adapters: Sequence[SourceAdapter],
    client: httpx.AsyncClient,
    query: str,
    limit: int,
    timeout: float,
) -> list[Track]:
    """Query all adapters in parallel and merge their playable tracks."""
    batches = await asyncio.gather(
        *(_query_source(a, client, query, limit, timeout) for a in adapters)
    )
    results: dict[Source, list[Track]] = {}
    for adapter, tracks in zip(adapters, batches, strict=True):
        results.setdefault(adapter.source, []).extend(tracks)
    return merge_results(results, limit)
