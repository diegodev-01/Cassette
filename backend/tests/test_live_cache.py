"""The live lookup cache: TTL, LRU, no error caching, single-flight."""

import asyncio

import pytest

from app.config import Settings
from app.recommender.live_cache import LiveCache


class Clock:
    """A clock tests move by hand."""

    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


class Fetcher:
    """An async fetch that counts calls and returns `value`."""

    def __init__(self, value="v", delay: float = 0.0, error: Exception | None = None) -> None:
        self.value = value
        self.delay = delay
        self.error = error
        self.calls = 0

    async def __call__(self):
        self.calls += 1
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error
        return self.value


def make(ttl=600.0, size=8) -> tuple[LiveCache, Clock]:
    clock = Clock()
    return LiveCache(ttl, size, clock), clock


# --- hit and miss -------------------------------------------------------------


async def test_a_miss_fetches_and_a_second_call_hits():
    cache, _ = make()
    fetch = Fetcher("a")
    assert await cache.get_or_fetch("k", fetch) == ("a", False)
    assert await cache.get_or_fetch("k", fetch) == ("a", True)
    assert fetch.calls == 1


async def test_different_keys_are_independent():
    cache, _ = make()
    one, two = Fetcher("1"), Fetcher("2")
    assert (await cache.get_or_fetch("a", one))[0] == "1"
    assert (await cache.get_or_fetch("b", two))[0] == "2"
    assert (one.calls, two.calls) == (1, 1)
    assert len(cache) == 2


async def test_an_empty_successful_result_is_cached():
    cache, _ = make()
    fetch = Fetcher(())
    await cache.get_or_fetch("k", fetch)
    assert await cache.get_or_fetch("k", fetch) == ((), True)
    assert fetch.calls == 1


# --- TTL ------------------------------------------------------------------------


async def test_an_entry_expires_after_the_ttl():
    cache, clock = make(ttl=600)
    fetch = Fetcher("old")
    await cache.get_or_fetch("k", fetch)
    clock.advance(599)
    assert (await cache.get_or_fetch("k", fetch))[1] is True
    clock.advance(1)  # exactly at the TTL: expired
    fetch.value = "new"
    assert await cache.get_or_fetch("k", fetch) == ("new", False)
    assert fetch.calls == 2


async def test_a_hit_does_not_extend_the_ttl():
    cache, clock = make(ttl=100)
    fetch = Fetcher()
    await cache.get_or_fetch("k", fetch)
    clock.advance(60)
    await cache.get_or_fetch("k", fetch)
    clock.advance(41)
    assert (await cache.get_or_fetch("k", fetch))[1] is False


async def test_the_ttl_counts_from_when_the_fetch_finished():
    cache, clock = make(ttl=100)

    async def slow():
        clock.advance(30)
        return "v"

    await cache.get_or_fetch("k", slow)
    clock.advance(99)
    assert "k" in cache
    clock.advance(1)
    assert "k" not in cache


# --- LRU ------------------------------------------------------------------------


async def test_the_least_recently_used_entry_is_evicted():
    cache, _ = make(size=2)
    for key in ("a", "b"):
        await cache.get_or_fetch(key, Fetcher(key))
    await cache.get_or_fetch("a", Fetcher("unused"))  # a is now the most recent
    await cache.get_or_fetch("c", Fetcher("c"))  # evicts b
    assert "a" in cache and "c" in cache
    assert "b" not in cache
    assert len(cache) == 2


async def test_an_evicted_key_is_fetched_again():
    cache, _ = make(size=1)
    first = Fetcher("a")
    await cache.get_or_fetch("a", first)
    await cache.get_or_fetch("b", Fetcher("b"))
    await cache.get_or_fetch("a", first)
    assert first.calls == 2


async def test_the_size_never_exceeds_the_maximum():
    cache, _ = make(size=3)
    for i in range(20):
        await cache.get_or_fetch(i, Fetcher(i))
    assert len(cache) == 3


# --- errors ---------------------------------------------------------------------


async def test_errors_are_not_cached_and_propagate():
    cache, _ = make()
    failing = Fetcher(error=RuntimeError("boom"))
    with pytest.raises(RuntimeError):
        await cache.get_or_fetch("k", failing)
    assert "k" not in cache and len(cache) == 0
    # The next call tries again, and a success is then cached.
    ok = Fetcher("fine")
    assert await cache.get_or_fetch("k", ok) == ("fine", False)
    assert await cache.get_or_fetch("k", ok) == ("fine", True)
    assert failing.calls == 1 and ok.calls == 1


async def test_a_failed_refresh_keeps_nothing_stale():
    cache, clock = make(ttl=10)
    await cache.get_or_fetch("k", Fetcher("v"))
    clock.advance(11)
    with pytest.raises(ValueError):
        await cache.get_or_fetch("k", Fetcher(error=ValueError()))
    assert "k" not in cache


# --- single flight -----------------------------------------------------------------


async def test_concurrent_misses_share_one_fetch():
    cache, _ = make()
    fetch = Fetcher("shared", delay=0.02)
    results = await asyncio.gather(*(cache.get_or_fetch("k", fetch) for _ in range(5)))
    assert fetch.calls == 1
    assert [value for value, _ in results] == ["shared"] * 5
    # One caller fetched; the other four were served by the in-flight fetch.
    assert sorted(served for _, served in results) == [False, True, True, True, True]


async def test_concurrent_misses_on_different_keys_do_not_share():
    cache, _ = make()
    one, two = Fetcher("1", delay=0.01), Fetcher("2", delay=0.01)
    await asyncio.gather(cache.get_or_fetch("a", one), cache.get_or_fetch("b", two))
    assert (one.calls, two.calls) == (1, 1)


async def test_waiters_share_a_failure_and_it_is_not_cached():
    cache, _ = make()
    fetch = Fetcher(delay=0.02, error=RuntimeError("boom"))
    results = await asyncio.gather(
        *(cache.get_or_fetch("k", fetch) for _ in range(3)), return_exceptions=True
    )
    assert fetch.calls == 1
    assert all(isinstance(r, RuntimeError) for r in results)
    assert len(cache) == 0
    # Not stuck in flight: a later call fetches again.
    again = Fetcher("ok")
    assert await cache.get_or_fetch("k", again) == ("ok", False)


async def test_a_cancelled_waiter_does_not_cancel_the_shared_fetch():
    cache, _ = make()
    fetch = Fetcher("done", delay=0.05)
    first = asyncio.create_task(cache.get_or_fetch("k", fetch))
    await asyncio.sleep(0)
    second = asyncio.create_task(cache.get_or_fetch("k", fetch))
    await asyncio.sleep(0.01)
    first.cancel()
    assert await second == ("done", True)
    assert fetch.calls == 1
    assert (await cache.get_or_fetch("k", fetch))[1] is True


async def test_a_fetch_nobody_waits_for_still_fills_the_cache():
    cache, _ = make()
    fetch = Fetcher("late", delay=0.03)
    waiter = asyncio.create_task(cache.get_or_fetch("k", fetch))
    await asyncio.sleep(0.005)
    waiter.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter
    await asyncio.sleep(0.05)
    assert "k" in cache


# --- construction and settings ------------------------------------------------------


@pytest.mark.parametrize("ttl,size", [(0, 4), (-1, 4), (10, 0)])
def test_invalid_construction_is_rejected(ttl, size):
    with pytest.raises(ValueError):
        LiveCache(ttl, size)


def test_cache_settings_defaults_and_bounds():
    settings = Settings(_env_file=None)
    assert settings.side_b_live_cache_ttl_sec == 300
    assert settings.side_b_live_cache_max_entries == 512
    assert Settings(_env_file=None, side_b_live_cache_ttl_sec=60).side_b_live_cache_ttl_sec == 60
    assert Settings(_env_file=None, side_b_live_cache_ttl_sec=600).side_b_live_cache_ttl_sec == 600
    for bad in (59, 601, 900):
        with pytest.raises(ValueError):
            Settings(_env_file=None, side_b_live_cache_ttl_sec=bad)
    with pytest.raises(ValueError):
        Settings(_env_file=None, side_b_live_cache_max_entries=0)


# --- wiring ---------------------------------------------------------------------------


def test_the_lifespan_creates_one_shared_cache_from_the_settings():
    from fastapi.testclient import TestClient

    from app.main import app, settings

    with TestClient(app):
        cache = app.state.live_cache
        assert isinstance(cache, LiveCache)
        assert cache._ttl == settings.side_b_live_cache_ttl_sec
        assert cache._max == settings.side_b_live_cache_max_entries


def test_the_dependency_creates_the_cache_once_without_a_lifespan():
    from types import SimpleNamespace

    from app.routers.search import get_live_cache

    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()))
    settings = Settings(_env_file=None, side_b_live_cache_ttl_sec=120, side_b_live_cache_max_entries=32)
    first = get_live_cache(request, settings)
    assert get_live_cache(request, settings) is first
    assert (first._ttl, first._max) == (120, 32)
