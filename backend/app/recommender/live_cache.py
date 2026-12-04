"""In-memory cache for live Side B lookups (artist search, related artists, top
tracks, genre charts, artist track searches).

One `LiveCache` serves the whole process (it lives on `app.state`) and is shared
by every request. It is:

* a TTL cache: an entry expires `ttl_sec` after it was stored;
* an LRU cache: past `max_entries`, the least recently used entry is evicted;
* single-flight: concurrent misses for the same key share one in-flight fetch,
  so only the first caller makes the request.

Only successful results are stored. A fetch that raises is never cached, and
every caller waiting on it gets the same exception. An empty but successful
answer (an artist that does not exist) is a result like any other.

Cached tracks keep their `playback` URLs. Some of those are signed and
short-lived (Deezer previews last about 15 minutes), so the 10-minute freshness
rule that the client applies to `playback` URLs still matters: the cache never
extends the life of a URL, it only delays when the backend asks for a new one.
The default TTL is 300 s (at most 600 s), so a URL served from the cache still
has most of its life left, and the client's one re-resolve on a playback error
covers the rest.

The clock is injectable so tests can move time without sleeping.
"""

import asyncio
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Hashable
from dataclasses import dataclass
from typing import Any, Generic, TypeVar

T = TypeVar("T")


@dataclass
class _Entry(Generic[T]):
    value: T
    expires_at: float


class LiveCache:
    """Async TTL + LRU cache with single-flight fetches. Safe under asyncio."""

    def __init__(
        self,
        ttl_sec: float,
        max_entries: int,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if ttl_sec <= 0:
            raise ValueError("ttl_sec must be positive")
        if max_entries < 1:
            raise ValueError("max_entries must be at least 1")
        self._ttl = ttl_sec
        self._max = max_entries
        self._clock = clock
        self._entries: OrderedDict[Hashable, _Entry[Any]] = OrderedDict()
        self._inflight: dict[Hashable, asyncio.Task[Any]] = {}

    def __len__(self) -> int:
        return len(self._entries)

    def __contains__(self, key: Hashable) -> bool:
        """Whether a live (unexpired) entry exists. Does not refresh its recency."""
        entry = self._entries.get(key)
        return entry is not None and entry.expires_at > self._clock()

    def clear(self) -> None:
        self._entries.clear()

    async def get_or_fetch(
        self, key: Hashable, fetch: Callable[[], Awaitable[T]]
    ) -> tuple[T, bool]:
        """The value for `key` and whether it was served without a new fetch.

        A stored entry, or a fetch another caller already has in flight, counts
        as served (`True`). Otherwise `fetch` runs, its result is stored, and
        the flag is `False`. If `fetch` raises, nothing is stored and the
        exception propagates to every caller waiting on that fetch.
        """
        now = self._clock()
        entry = self._entries.get(key)
        if entry is not None:
            if entry.expires_at > now:
                self._entries.move_to_end(key)
                return entry.value, True
            del self._entries[key]

        loop = asyncio.get_running_loop()
        task = self._inflight.get(key)
        if task is not None and task.get_loop() is loop and not task.done():
            # Shielded: a waiter that is cancelled (a request deadline) must not
            # cancel the fetch that other waiters depend on.
            return await asyncio.shield(task), True

        task = loop.create_task(self._run(key, fetch))
        self._inflight[key] = task
        task.add_done_callback(lambda done, k=key: self._settled(k, done))
        return await asyncio.shield(task), False

    async def _run(self, key: Hashable, fetch: Callable[[], Awaitable[T]]) -> T:
        value = await fetch()
        self._store(key, value)
        return value

    def _store(self, key: Hashable, value: Any) -> None:
        self._entries[key] = _Entry(value, self._clock() + self._ttl)
        self._entries.move_to_end(key)
        while len(self._entries) > self._max:
            self._entries.popitem(last=False)

    def _settled(self, key: Hashable, task: "asyncio.Task[Any]") -> None:
        if self._inflight.get(key) is task:
            del self._inflight[key]
        # Mark the exception as retrieved: waiters already received it, and a
        # fetch nobody waits for any more must not log "never retrieved".
        if not task.cancelled():
            task.exception()
