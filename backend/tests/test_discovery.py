"""Deezer discovery lookups. Fixtures are trimmed live responses with fake tokens."""

import asyncio
import copy
import logging

import httpx
import pytest
from helpers import load_fixture

from app.dataset import DatasetRow, FeatureIndex
from app.dataset.deezer_genres import DEEZER_GENRE_IDS, DEEZER_GENRES
from app.dataset.heuristics import GENRE_PRIORS
from app.models.track import PlaybackType, Source
from app.recommender.discovery import (
    DISCOVERY_CONCURRENCY,
    MAX_DISCOVERY_REQUESTS,
    DeezerDiscovery,
    DiscoveryProvider,
    RelatedArtist,
)

TIMEOUT = 1.75

SEARCH = load_fixture("deezer_artist_search.json")
RELATED = load_fixture("deezer_related.json")
TOP = load_fixture("deezer_artist_top.json")
CHART = load_fixture("deezer_chart.json")


def provider_for(handler, feature_index=None, **kwargs) -> tuple[DeezerDiscovery, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    async def wrapped(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        result = handler(request)
        if asyncio.iscoroutine(result):
            result = await result
        return result

    client = httpx.AsyncClient(transport=httpx.MockTransport(wrapped))
    return DeezerDiscovery(client, TIMEOUT, feature_index, **kwargs), seen


def routes(payloads: dict[str, object]):
    """Handler answering by URL path; unknown paths get a 404."""

    def handler(request: httpx.Request) -> httpx.Response:
        payload = payloads.get(request.url.path)
        if payload is None:
            return httpx.Response(404, json={"error": "x"})
        return httpx.Response(200, json=payload)

    return handler


# --- shared genre mapping -----------------------------------------------------


def test_genre_ids_are_shared_with_the_builder():
    from scripts import build_dataset as bd

    assert bd.DEEZER_GENRES is DEEZER_GENRES
    assert set(DEEZER_GENRES.values()) <= set(GENRE_PRIORS)
    assert DEEZER_GENRE_IDS["metal"] == 464
    assert len(DEEZER_GENRE_IDS) == len(DEEZER_GENRES)


def test_deezer_discovery_has_the_provider_methods():
    provider, _ = provider_for(routes({}))
    for name in DiscoveryProvider.__dict__:
        if not name.startswith("_"):
            assert callable(getattr(provider, name))


# --- find_artist ------------------------------------------------------------


async def test_find_artist_returns_the_id_of_an_exact_name_match():
    provider, seen = provider_for(routes({"/search/artist": SEARCH}))
    assert await provider.find_artist("Slipknot") == "117"
    (request,) = seen
    assert request.url.params["q"] == "Slipknot"


async def test_find_artist_matches_after_normalization():
    provider, _ = provider_for(routes({"/search/artist": SEARCH}))
    assert await provider.find_artist("  SLIPKNOT ") == "117"


async def test_find_artist_rejects_a_fuzzy_hit():
    provider, _ = provider_for(routes({"/search/artist": SEARCH}))
    assert await provider.find_artist("Slip") is None


async def test_find_artist_picks_the_exact_hit_among_several():
    payload = {
        "data": [
            {"id": 5, "name": "Slipknot Tribute", "nb_fan": 1},
            {"id": 117, "name": "Slipknot", "nb_fan": 4163833},
        ]
    }
    provider, _ = provider_for(routes({"/search/artist": payload}))
    assert await provider.find_artist("Slipknot") == "117"


async def test_find_artist_blank_name_makes_no_request():
    provider, seen = provider_for(routes({"/search/artist": SEARCH}))
    assert await provider.find_artist("   ") is None
    assert seen == []


async def test_find_artist_no_results():
    provider, _ = provider_for(routes({"/search/artist": {"data": [], "total": 0}}))
    assert await provider.find_artist("Slipknot") is None


# --- related_artists --------------------------------------------------------


async def test_related_artists_are_normalized():
    provider, seen = provider_for(routes({"/artist/117/related": RELATED}))
    related = await provider.related_artists("117", 10)
    assert related == [
        RelatedArtist(id="1327", name="KoЯn", nb_fan=2635894),
        RelatedArtist(id="935", name="Drowning Pool", nb_fan=454085),
        RelatedArtist(id="406", name="Avenged Sevenfold", nb_fan=1940822),
        RelatedArtist(id="2127", name="Disturbed", nb_fan=1516161),
    ]
    assert seen[0].url.params["limit"] == "10"


async def test_related_artists_skip_malformed_items():
    payload = {"data": [{"id": 1, "name": ""}, {"name": "No Id"}, {"id": 2, "name": "Ok"}, "x"]}
    provider, _ = provider_for(routes({"/artist/117/related": payload}))
    assert await provider.related_artists("117", 5) == [RelatedArtist("2", "Ok", None)]


@pytest.mark.parametrize("artist_id", ["", "abc", "117/top", "../x", "1 2"])
async def test_non_numeric_artist_ids_make_no_request(artist_id):
    provider, seen = provider_for(routes({}))
    assert await provider.related_artists(artist_id, 5) == []
    assert await provider.artist_top_tracks(artist_id, 5) == []
    assert seen == []


# --- artist_top_tracks ------------------------------------------------------


async def test_artist_top_tracks_are_normalized_with_rank():
    provider, seen = provider_for(routes({"/artist/117/top": TOP}))
    found = await provider.artist_top_tracks("117", 10)
    assert [d.track.title for d in found] == ["Duality", "Psychosocial", "Before I Forget"]
    assert [d.rank for d in found] == [879754, 834310, 799850]
    first = found[0].track
    assert first.track_id == "dz_3819908"
    assert first.source is Source.DEEZER
    assert first.source_badge == "via Deezer"
    assert first.artist == "Slipknot"
    assert first.duration_sec == 252
    assert first.playback.type is PlaybackType.PREVIEW
    assert first.playback.url is not None
    assert first.audio_features is None
    assert seen[0].url.params["limit"] == "10"


# --- genre_chart_tracks -----------------------------------------------------


async def test_genre_chart_uses_the_builder_genre_id_and_drops_unplayable():
    provider, seen = provider_for(routes({"/chart/132/tracks": CHART}))
    found = await provider.genre_chart_tracks("pop", 50)
    # The fourth chart item has an empty preview.
    assert [d.track.title for d in found] == ["NO CRY", "Agradece", "COMPA COLETO (uy_como)"]
    assert all(d.track.track_id.startswith("dz_") for d in found)
    assert seen[0].url.path == "/chart/132/tracks"
    assert seen[0].url.params["limit"] == "50"


async def test_genre_without_a_chart_makes_no_request():
    provider, seen = provider_for(routes({}))
    assert await provider.genre_chart_tracks("ambient", 50) == []
    assert seen == []


@pytest.mark.parametrize("genre", sorted(DEEZER_GENRE_IDS))
async def test_every_charted_genre_requests_its_own_id(genre):
    provider, seen = provider_for(routes({}))
    await provider.genre_chart_tracks(genre, 5)
    assert seen[0].url.path == f"/chart/{DEEZER_GENRE_IDS[genre]}/tracks"


# --- playability --------------------------------------------------------------


def with_item(payload, **changes):
    data = copy.deepcopy(payload)
    data["data"][0].update(changes)
    return data


@pytest.mark.parametrize("preview", ["", None])
async def test_tracks_without_a_preview_are_dropped(preview):
    payload = with_item(TOP, preview=preview)
    provider, _ = provider_for(routes({"/artist/117/top": payload}))
    found = await provider.artist_top_tracks("117", 10)
    assert [d.track.title for d in found] == ["Psychosocial", "Before I Forget"]


async def test_tracks_that_fail_to_normalize_are_dropped():
    payload = copy.deepcopy(TOP)
    del payload["data"][1]["artist"]
    payload["data"][2]["duration"] = 0
    provider, _ = provider_for(routes({"/artist/117/top": payload}))
    found = await provider.artist_top_tracks("117", 10)
    assert [d.track.title for d in found] == ["Duality"]


async def test_missing_rank_is_none():
    payload = with_item(TOP)
    del payload["data"][0]["rank"]
    provider, _ = provider_for(routes({"/artist/117/top": payload}))
    found = await provider.artist_top_tracks("117", 10)
    assert found[0].rank is None
    assert found[1].rank == 834310


# --- enrichment ---------------------------------------------------------------


async def test_tracks_are_enriched_when_the_feature_index_matches():
    row = DatasetRow(
        dataset_id="r1", artist="Slipknot", title="Psychosocial",
        energy=0.9, valence=0.3, tempo=140.0, tags=["metal"],
    )
    provider, _ = provider_for(
        routes({"/artist/117/top": TOP}), FeatureIndex.from_rows([row])
    )
    found = await provider.artist_top_tracks("117", 10)
    by_title = {d.track.title: d for d in found}
    features = by_title["Psychosocial"].track.audio_features
    assert features is not None and features.tempo == 140.0
    assert by_title["Duality"].track.audio_features is None
    assert by_title["Psychosocial"].rank == 834310


async def test_without_a_feature_index_tracks_stay_unenriched():
    provider, _ = provider_for(routes({"/artist/117/top": TOP}))
    found = await provider.artist_top_tracks("117", 10)
    assert all(d.track.audio_features is None for d in found)


# --- failures give empty results ---------------------------------------------------


def failing_handlers():
    def http_500(request):
        return httpx.Response(500, json={"error": "x"})

    def http_429(request):
        return httpx.Response(429, json={})

    def deezer_error(request):
        return httpx.Response(
            200, json={"error": {"type": "Exception", "message": "Quota", "code": 4}}
        )

    def not_json(request):
        return httpx.Response(200, content=b"<html>")

    def wrong_shape(request):
        return httpx.Response(200, json=["not", "an", "object"])

    def data_not_a_list(request):
        return httpx.Response(200, json={"data": "nope"})

    def transport_error(request):
        raise httpx.ConnectError("boom", request=request)

    return [
        http_500, http_429, deezer_error, not_json, wrong_shape, data_not_a_list, transport_error
    ]


@pytest.mark.parametrize("handler", failing_handlers(), ids=lambda h: h.__name__)
async def test_every_method_returns_empty_on_failure(handler):
    provider, _ = provider_for(handler)
    assert await provider.find_artist("Slipknot") is None
    assert await provider.related_artists("117", 10) == []
    assert await provider.artist_top_tracks("117", 10) == []
    assert await provider.genre_chart_tracks("metal", 50) == []


async def test_a_slow_answer_times_out_to_an_empty_result(monkeypatch):
    async def slow(request):
        await asyncio.sleep(5)
        return httpx.Response(200, json=TOP)

    client = httpx.AsyncClient(transport=httpx.MockTransport(slow))
    provider = DeezerDiscovery(client, 0.05)
    assert await provider.artist_top_tracks("117", 10) == []
    assert await provider.find_artist("Slipknot") is None


async def test_failures_log_only_the_error_class(caplog):
    caplog.set_level(logging.DEBUG)

    def boom(request):
        raise httpx.ConnectError("secret-host.example", request=request)

    provider, _ = provider_for(boom)
    await provider.artist_top_tracks("117", 10)
    assert "ConnectError" in caplog.text
    assert "secret-host" not in caplog.text
    assert "http" not in caplog.text


# --- budget and concurrency -----------------------------------------------------


async def test_the_request_budget_is_never_exceeded():
    provider, seen = provider_for(routes({"/artist/117/top": TOP}), max_requests=3)
    for _ in range(6):
        await provider.artist_top_tracks("117", 10)
    assert len(seen) == 3
    assert provider.requests_made == 3
    # An exhausted budget answers empty, silently.
    assert await provider.artist_top_tracks("117", 10) == []


def test_default_budget_and_concurrency():
    assert MAX_DISCOVERY_REQUESTS == 12
    assert 3 <= DISCOVERY_CONCURRENCY <= 5


async def test_in_flight_requests_are_bounded():
    current = peak = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal current, peak
        current += 1
        peak = max(peak, current)
        await asyncio.sleep(0.01)
        current -= 1
        return httpx.Response(200, json=TOP)

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    provider = DeezerDiscovery(client, TIMEOUT, concurrency=2)
    await asyncio.gather(*(provider.artist_top_tracks("117", 5) for _ in range(8)))
    assert peak == 2


async def test_limits_are_clamped():
    provider, seen = provider_for(routes({}))
    await provider.artist_top_tracks("117", 10_000)
    await provider.artist_top_tracks("117", 0)
    assert [r.url.params["limit"] for r in seen] == ["100", "1"]


# --- shared cache ---------------------------------------------------------------------


def cached_provider(handler, cache=None, **kwargs):
    from app.recommender.live_cache import LiveCache

    cache = cache if cache is not None else LiveCache(600, 64)
    provider, seen = provider_for(handler, cache=cache, **kwargs)
    return provider, seen, cache


async def test_a_repeated_lookup_is_served_from_the_cache():
    provider, seen, _ = cached_provider(routes({"/artist/117/top": TOP}))
    first = await provider.artist_top_tracks("117", 10)
    second = await provider.artist_top_tracks("117", 10)
    assert len(seen) == 1
    assert [d.track.track_id for d in second] == [d.track.track_id for d in first]
    assert provider.cache_hits == 1


async def test_every_lookup_kind_is_cached():
    provider, seen, _ = cached_provider(
        routes(
            {
                "/search/artist": SEARCH,
                "/artist/117/related": RELATED,
                "/artist/117/top": TOP,
                "/chart/132/tracks": CHART,
            }
        )
    )
    for _ in range(2):
        assert await provider.find_artist("Slipknot") == "117"
        assert await provider.related_artists("117", 10)
        assert await provider.artist_top_tracks("117", 10)
        assert await provider.genre_chart_tracks("pop", 50)
    assert len(seen) == 4
    assert provider.cache_hits == 4


async def test_the_cache_is_shared_between_provider_instances():
    from app.recommender.live_cache import LiveCache

    cache = LiveCache(600, 64)
    one, seen_one, _ = cached_provider(routes({"/artist/117/top": TOP}), cache)
    two, seen_two, _ = cached_provider(routes({"/artist/117/top": TOP}), cache)
    await one.artist_top_tracks("117", 10)
    await two.artist_top_tracks("117", 10)
    assert (len(seen_one), len(seen_two)) == (1, 0)
    assert two.cache_hits == 1 and two.requests_made == 0


async def test_cache_hits_do_not_count_toward_the_request_cap():
    from app.recommender.live_cache import LiveCache

    cache = LiveCache(600, 64)
    warm, _, _ = cached_provider(routes({"/artist/117/top": TOP}), cache)
    await warm.artist_top_tracks("117", 10)

    provider, seen, _ = cached_provider(
        routes({"/artist/117/top": TOP, "/artist/935/top": TOP}), cache, max_requests=2
    )
    for _ in range(5):
        assert await provider.artist_top_tracks("117", 10)  # hits
    assert provider.requests_made == 0 and provider.requests_remaining == 2
    # Both real requests still fit under the cap of 2.
    assert await provider.artist_top_tracks("935", 10)
    assert await provider.artist_top_tracks("935", 5)
    assert provider.requests_made == 2 and provider.requests_remaining == 0
    assert await provider.artist_top_tracks("935", 3) == []  # a third real request: capped
    assert len(seen) == 2
    assert provider.cache_hits == 5


async def test_a_lookup_that_joins_an_in_flight_one_is_not_a_request():
    async def slow(request):
        await asyncio.sleep(0.02)
        return httpx.Response(200, json=TOP)

    provider, seen, _ = cached_provider(slow)
    results = await asyncio.gather(*(provider.artist_top_tracks("117", 10) for _ in range(4)))
    assert all(len(r) == 3 for r in results)
    assert len(seen) == 1
    assert provider.requests_made == 1
    assert provider.cache_hits == 3


@pytest.mark.parametrize("handler", failing_handlers(), ids=lambda h: h.__name__)
async def test_failures_are_not_cached(handler):
    provider, seen, cache = cached_provider(handler)
    assert await provider.artist_top_tracks("117", 10) == []
    assert await provider.find_artist("Slipknot") is None
    assert len(cache) == 0
    await provider.artist_top_tracks("117", 10)
    # The failed lookup was retried instead of replayed from the cache.
    assert len(seen) == 3
    assert provider.cache_hits == 0


async def test_a_failure_does_not_poison_a_later_success():
    state = {"ok": False}

    def handler(request):
        if not state["ok"]:
            return httpx.Response(500, json={})
        return httpx.Response(200, json=TOP)

    provider, seen, _ = cached_provider(handler)
    assert await provider.artist_top_tracks("117", 10) == []
    state["ok"] = True
    assert len(await provider.artist_top_tracks("117", 10)) == 3
    assert len(await provider.artist_top_tracks("117", 10)) == 3
    assert len(seen) == 2


async def test_a_capped_lookup_is_not_cached():
    provider, seen, cache = cached_provider(routes({"/artist/117/top": TOP}), max_requests=0)
    assert await provider.artist_top_tracks("117", 10) == []
    assert len(cache) == 0 and seen == []
    assert provider.failures == {}


async def test_an_unknown_artist_is_cached_as_a_successful_empty_answer():
    provider, seen, _ = cached_provider(routes({"/search/artist": {"data": [], "total": 0}}))
    assert await provider.find_artist("Nobody") is None
    assert await provider.find_artist("Nobody") is None
    assert len(seen) == 1


async def test_cached_tracks_keep_their_playback_urls():
    provider, _, _ = cached_provider(routes({"/artist/117/top": TOP}))
    first = await provider.artist_top_tracks("117", 10)
    second = await provider.artist_top_tracks("117", 10)
    assert first[0].track.playback.url is not None
    assert second[0].track.playback.url == first[0].track.playback.url


async def test_enrichment_uses_the_callers_feature_index_not_the_cached_one():
    from app.recommender.live_cache import LiveCache

    cache = LiveCache(600, 64)
    row = DatasetRow(
        dataset_id="r1", artist="Slipknot", title="Psychosocial",
        energy=0.9, valence=0.3, tempo=140.0, tags=["metal"],
    )
    enriched, _, _ = cached_provider(
        routes({"/artist/117/top": TOP}), cache, feature_index=FeatureIndex.from_rows([row])
    )
    plain, seen, _ = cached_provider(routes({"/artist/117/top": TOP}), cache)
    assert any(d.track.audio_features for d in await enriched.artist_top_tracks("117", 10))
    assert not any(d.track.audio_features for d in await plain.artist_top_tracks("117", 10))
    assert seen == []


async def test_callers_cannot_change_the_cached_list():
    provider, _, _ = cached_provider(routes({"/artist/117/related": RELATED}))
    first = await provider.related_artists("117", 10)
    first.clear()
    assert len(await provider.related_artists("117", 10)) == 4


# --- failure kinds -------------------------------------------------------------------


@pytest.mark.parametrize(
    "handler,kind",
    [
        (failing_handlers()[0], "error"),
        (failing_handlers()[1], "rate_limited"),
        (failing_handlers()[2], "rate_limited"),
        (failing_handlers()[3], "error"),
        (failing_handlers()[6], "error"),
    ],
    ids=["http_500", "http_429", "deezer_quota", "not_json", "transport_error"],
)
async def test_failures_are_tallied_by_kind(handler, kind):
    provider, _ = provider_for(handler)
    await provider.artist_top_tracks("117", 10)
    assert provider.failures == {kind: 1}


async def test_a_timeout_is_tallied_as_a_timeout():
    async def slow(request):
        await asyncio.sleep(5)
        return httpx.Response(200, json=TOP)

    provider = DeezerDiscovery(httpx.AsyncClient(transport=httpx.MockTransport(slow)), 0.05)
    await provider.artist_top_tracks("117", 10)
    assert provider.failures == {"timeout": 1}


async def test_a_deezer_error_with_another_code_is_not_a_rate_limit():
    def handler(request):
        return httpx.Response(200, json={"error": {"code": 800, "type": "DataException"}})

    provider, _ = provider_for(handler)
    await provider.artist_top_tracks("117", 10)
    assert provider.failures == {"error": 1}
