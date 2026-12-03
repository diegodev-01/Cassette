"""`POST /tracks/resolve` and `resolve_track_ids`."""

import asyncio
import copy
import logging
import time

import httpx
import pytest
from fastapi.testclient import TestClient
from helpers import json_response, load_fixture, make_settings, routed_client, status_response

from app.aggregator.adapters import build_adapters
from app.aggregator.adapters.deezer import DeezerAdapter
from app.aggregator.adapters.jamendo import JamendoAdapter
from app.aggregator.lookup import (
    MAX_CONCURRENT_LOOKUPS,
    resolve_track_ids,
    unique_valid_ids,
)
from app.config import get_settings
from app.dataset import DatasetRow, FeatureIndex
from app.main import app
from app.models.track import Source
from app.routers.search import get_adapters, get_feature_index, get_http_client

DZ = load_fixture("deezer_lookup.json")
IT_HOST = "itunes.apple.com"
DZ_HOST = "api.deezer.com"
AU_HOST = "api.audius.co"


def dz_track(native: str, **overrides) -> dict:
    """The Deezer lookup fixture re-keyed to `native` (a numeric string)."""
    return {**copy.deepcopy(DZ), "id": int(native), **overrides}


def dz_by_id(request: httpx.Request) -> httpx.Response:
    native = request.url.path.rsplit("/", 1)[1]
    return httpx.Response(200, json=dz_track(native))


ALL_OK = {
    DZ_HOST: dz_by_id,
    IT_HOST: json_response("itunes_lookup.json"),
    AU_HOST: json_response("audius_lookup.json"),
}


def short(**updates):
    """Settings with limits below their configured lower bounds, for fast tests."""
    return make_settings().model_copy(update=updates)


@pytest.fixture
def make_client():
    def factory(routes, *, settings=None, index: FeatureIndex | None = None, adapters=None):
        settings = settings or make_settings()
        mock = routed_client(routes)
        app.dependency_overrides[get_feature_index] = lambda: index or FeatureIndex.empty()
        app.dependency_overrides[get_settings] = lambda: settings
        app.dependency_overrides[get_http_client] = lambda: mock
        app.dependency_overrides[get_adapters] = lambda: (
            adapters if adapters is not None else build_adapters(settings)
        )
        return TestClient(app)

    yield factory
    app.dependency_overrides.clear()


def resolve(client: TestClient, ids) -> httpx.Response:
    return client.post("/tracks/resolve", json={"track_ids": ids})


def ids_of(response: httpx.Response) -> list[str]:
    return [t["track_id"] for t in response.json()["tracks"]]


# --- happy path and contract -------------------------------------------------------


def test_resolves_across_sources_in_request_order(make_client):
    response = resolve(make_client(ALL_OK), ["au_bVrd2zW", "dz_3135556", "it_697195462"])
    assert response.status_code == 200
    assert ids_of(response) == ["au_bVrd2zW", "dz_3135556", "it_697195462"]
    by_id = {t["track_id"]: t for t in response.json()["tracks"]}
    assert by_id["dz_3135556"]["source_badge"] == "via Deezer"
    assert by_id["it_697195462"]["playback"]["type"] == "preview"
    assert by_id["au_bVrd2zW"]["playback"]["type"] == "stream"


def test_response_tracks_have_the_search_track_shape(make_client):
    track = resolve(make_client(ALL_OK), ["dz_3135556"]).json()["tracks"][0]
    assert set(track) == {
        "track_id",
        "source",
        "source_badge",
        "title",
        "artist",
        "album_art_url",
        "duration_sec",
        "playback",
        "tags",
        "audio_features",
    }
    assert track["duration_sec"] == 226
    assert track["playback"]["url"].startswith("https://cdnt-preview.dzcdn.net/")
    assert track["audio_features"] is None


def test_exactly_100_ids_are_accepted(make_client):
    ids = [f"dz_{n}" for n in range(1, 101)]
    response = resolve(make_client(ALL_OK), ids)
    assert response.status_code == 200
    assert ids_of(response) == ids


# --- validation (422) ---------------------------------------------------------------


@pytest.mark.parametrize(
    "ids",
    [
        [],
        [f"dz_{n}" for n in range(101)],
        ["xx_123"],
        ["DZ_123"],
        ["dz123"],
        ["dz_"],
        ["_123"],
        ["dz_" + "1" * 65],
        ["dz_12 3"],
        ["dz_12-3"],
        ["dz_1\n"],
        ["dz_1", "bogus"],
        [5],
        [None],
        [["dz_1"]],
        "dz_1",
    ],
    ids=lambda v: repr(v)[:30],
)
def test_invalid_track_ids_return_422(make_client, ids):
    called = []
    routes = {DZ_HOST: lambda r: called.append(r) or httpx.Response(500)}
    assert resolve(make_client(routes), ids).status_code == 422
    assert called == []


def test_missing_track_ids_field_returns_422(make_client):
    assert make_client(ALL_OK).post("/tracks/resolve", json={}).status_code == 422


def test_max_length_native_id_is_accepted(make_client):
    ids = ["dz_" + "1" * 64]
    assert resolve(make_client(ALL_OK), ids).status_code == 200


def test_unique_valid_ids_drops_bad_and_duplicate_values_keeping_order():
    assert unique_valid_ids(["dz_2", "bad", "dz_1", "dz_2", 5, None, "dz_1\n"]) == [
        "dz_2",
        "dz_1",
    ]


# --- dedup and order ------------------------------------------------------------------


def test_duplicates_are_removed_keeping_first_occurrence(make_client):
    seen: list[str] = []

    def handler(request):
        seen.append(request.url.path)
        return dz_by_id(request)

    response = resolve(make_client({DZ_HOST: handler}), ["dz_2", "dz_1", "dz_2", "dz_1"])
    assert ids_of(response) == ["dz_2", "dz_1"]
    assert sorted(seen) == ["/track/1", "/track/2"]


def test_response_order_is_request_order_not_completion_order(make_client):
    async def handler(request):
        native = int(request.url.path.rsplit("/", 1)[1])
        # The first requested ID finishes last.
        await asyncio.sleep(0.05 * (4 - native))
        return dz_by_id(request)

    response = resolve(make_client({DZ_HOST: handler}), ["dz_1", "dz_2", "dz_3"])
    assert ids_of(response) == ["dz_1", "dz_2", "dz_3"]


# --- omissions -------------------------------------------------------------------------


def test_spotify_and_dataset_ids_are_omitted_without_any_request(make_client):
    called = []

    def forbidden(request):
        called.append(request.url.host)
        return httpx.Response(500)

    routes = {**ALL_OK, "api.spotify.com": forbidden}
    response = resolve(make_client(routes), ["sp_1", "ds_1", "dz_3135556", "ds_2"])
    assert response.status_code == 200
    assert ids_of(response) == ["dz_3135556"]
    assert called == []


@pytest.mark.parametrize("status", [401, 403, 429, 500])
def test_source_http_errors_are_omitted_silently(make_client, status):
    routes = {**ALL_OK, DZ_HOST: status_response(status)}
    response = resolve(make_client(routes), ["dz_3135556", "it_697195462", "au_bVrd2zW"])
    assert response.status_code == 200
    assert ids_of(response) == ["it_697195462", "au_bVrd2zW"]


def test_every_source_failing_still_returns_200_with_no_tracks(make_client):
    routes = {host: status_response(500) for host in ALL_OK}
    response = resolve(make_client(routes), ["dz_1", "it_1", "au_1"])
    assert response.status_code == 200
    assert response.json() == {"tracks": []}


def test_network_error_is_omitted_silently(make_client):
    def boom(request):
        raise httpx.ConnectError("refused")

    response = resolve(make_client({**ALL_OK, DZ_HOST: boom}), ["dz_1", "it_697195462"])
    assert ids_of(response) == ["it_697195462"]


def test_unknown_ids_are_omitted(make_client):
    routes = {
        **ALL_OK,
        DZ_HOST: lambda r: httpx.Response(200, json={"error": {"code": 800}}),
        IT_HOST: lambda r: httpx.Response(200, json={"resultCount": 0, "results": []}),
        AU_HOST: status_response(400),
    }
    response = resolve(make_client(routes), ["dz_1", "it_1", "au_1"])
    assert response.status_code == 200
    assert response.json() == {"tracks": []}


def test_unplayable_tracks_are_omitted(make_client):
    no_preview = dz_track("7", preview="")
    audius = copy.deepcopy(load_fixture("audius_lookup.json"))
    audius["data"]["is_streamable"] = False
    routes = {
        DZ_HOST: lambda r: httpx.Response(200, json=no_preview),
        AU_HOST: lambda r: httpx.Response(200, json=audius),
        IT_HOST: json_response("itunes_lookup.json"),
    }
    response = resolve(make_client(routes), ["dz_7", "au_bVrd2zW", "it_697195462"])
    assert ids_of(response) == ["it_697195462"]


def test_mismatched_returned_id_is_rejected(make_client):
    # The source answers with another track than the one asked for.
    routes = {DZ_HOST: lambda r: httpx.Response(200, json=dz_track("999"))}
    response = resolve(make_client(routes), ["dz_1", "dz_999"])
    assert ids_of(response) == ["dz_999"]


# --- credential-gated adapters -----------------------------------------------------------


def forbidden_routes():
    def forbidden(request):
        raise AssertionError(f"unexpected request to {request.url.host}")

    return {"api.soundcloud.com": forbidden, "api.jamendo.com": forbidden}


def test_credential_gated_ids_are_skipped_without_credentials(make_client):
    routes = {**ALL_OK, **forbidden_routes()}
    response = resolve(make_client(routes), ["sc_9847123", "jm_1532190", "dz_3135556"])
    assert response.status_code == 200
    assert ids_of(response) == ["dz_3135556"]


async def test_adapter_instance_without_credentials_is_skipped_even_if_passed_in():
    async with routed_client(forbidden_routes()) as client:
        tracks = await resolve_track_ids(
            ["jm_1532190"],
            [JamendoAdapter(make_settings())],
            client,
            make_settings(),
            FeatureIndex.empty(),
        )
    assert tracks == []


def test_credential_gated_ids_resolve_when_configured(make_client):
    # UNVERIFIED response shapes: see test_lookup_adapters.py.
    jamendo = copy.deepcopy(load_fixture("jamendo_tracks.json"))
    jamendo["results"] = jamendo["results"][:1]
    routes = {
        "api.soundcloud.com": lambda r: httpx.Response(
            200, json=load_fixture("soundcloud_tracks.json")[0]
        ),
        "api.jamendo.com": lambda r: httpx.Response(200, json=jamendo),
    }
    settings = make_settings(soundcloud_client_id="sc-key", jamendo_client_id="jm-key")
    response = resolve(make_client(routes, settings=settings), ["jm_1532190", "sc_9847123"])
    assert ids_of(response) == ["jm_1532190", "sc_9847123"]
    assert "sc-key" not in response.text and "jm-key" not in response.text


# --- timeouts, deadline, concurrency ---------------------------------------------------------


def test_slow_source_is_skipped_after_the_per_source_timeout(make_client):
    async def slow(request):
        await asyncio.sleep(5)
        return dz_by_id(request)

    settings = short(source_timeout_sec=0.05)
    started = time.monotonic()
    response = resolve(
        make_client({**ALL_OK, DZ_HOST: slow}, settings=settings),
        ["dz_1", "it_697195462"],
    )
    assert ids_of(response) == ["it_697195462"]
    assert time.monotonic() - started < 2


def test_overall_deadline_cancels_pending_lookups_and_keeps_finished_ones(make_client):
    started: list[str] = []
    cancelled: list[str] = []

    async def hang(request):
        started.append(request.url.path)
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            cancelled.append(request.url.path)
            raise
        return dz_by_id(request)

    # The per-source timeout is far longer than the deadline, so only the
    # deadline can end the hanging lookups.
    settings = short(source_timeout_sec=20.0, tracks_resolve_deadline_sec=0.3)
    began = time.monotonic()
    response = resolve(
        make_client({**ALL_OK, DZ_HOST: hang}, settings=settings),
        ["dz_1", "dz_2", "it_697195462", "dz_3"],
    )
    assert response.status_code == 200
    assert ids_of(response) == ["it_697195462"]
    assert time.monotonic() - began < 3
    assert sorted(started) == sorted(cancelled) == ["/track/1", "/track/2", "/track/3"]


def test_deadline_also_cancels_lookups_still_waiting_for_a_slot(make_client):
    started: list[str] = []

    async def hang(request):
        started.append(request.url.path)
        await asyncio.sleep(30)
        return dz_by_id(request)

    settings = short(source_timeout_sec=20.0, tracks_resolve_deadline_sec=0.3)
    began = time.monotonic()
    ids = [f"dz_{n}" for n in range(1, 13)]
    response = resolve(make_client({DZ_HOST: hang}, settings=settings), ids)
    assert response.json() == {"tracks": []}
    assert time.monotonic() - began < 3
    # Only the first 5 ever got a slot.
    assert len(started) == MAX_CONCURRENT_LOOKUPS


def test_concurrency_never_exceeds_five(make_client):
    in_flight = 0
    peak = 0

    async def handler(request):
        nonlocal in_flight, peak
        in_flight += 1
        peak = max(peak, in_flight)
        try:
            await asyncio.sleep(0.02)
        finally:
            in_flight -= 1
        return dz_by_id(request)

    ids = [f"dz_{n}" for n in range(1, 31)]
    response = resolve(make_client({DZ_HOST: handler}), ids)
    assert ids_of(response) == ids
    assert peak == MAX_CONCURRENT_LOOKUPS == 5


def test_waiting_for_a_slot_does_not_consume_the_per_source_timeout(make_client):
    async def handler(request):
        await asyncio.sleep(0.04)
        return dz_by_id(request)

    # 20 lookups of 40ms in waves of 5 take ~160ms in total, far more than
    # the 100ms timeout of any single lookup.
    settings = short(source_timeout_sec=0.1)
    ids = [f"dz_{n}" for n in range(1, 21)]
    assert ids_of(resolve(make_client({DZ_HOST: handler}, settings=settings), ids)) == ids


# --- enrichment ------------------------------------------------------------------------------


def dataset_row(artist: str, title: str) -> DatasetRow:
    return DatasetRow(
        dataset_id="d1",
        artist=artist,
        title=title,
        energy=0.9,
        valence=0.7,
        tempo=123.0,
        danceability=0.8,
        tags=["electro"],
    )


def test_dataset_enrichment_is_applied(make_client):
    index = FeatureIndex.from_rows(
        [dataset_row("Daft Punk", "Harder, Better, Faster, Stronger")]
    )
    tracks = resolve(make_client(ALL_OK, index=index), ["dz_3135556", "it_697195462"]).json()[
        "tracks"
    ]
    by_id = {t["track_id"]: t for t in tracks}
    assert by_id["dz_3135556"]["audio_features"] == {
        "energy": 0.9,
        "valence": 0.7,
        "tempo": 123.0,
    }
    assert by_id["dz_3135556"]["tags"] == ["electro"]
    assert "danceability" not in by_id["dz_3135556"]["audio_features"]
    assert by_id["it_697195462"]["audio_features"] is None
    assert list(by_id) == ["dz_3135556", "it_697195462"]


# --- logging ------------------------------------------------------------------------------------


class LeakyAdapter:
    """Raises errors whose messages carry a URL and a credential."""

    source = Source.DEEZER

    @classmethod
    def enabled(cls, settings) -> bool:
        return True

    async def lookup(self, client, native_id):
        raise RuntimeError("GET https://api.deezer.com/track/1?client_id=TOPSECRET failed")


def test_logs_contain_counts_only_no_urls_ids_or_secrets(make_client, caplog):
    caplog.set_level(logging.DEBUG)
    settings = make_settings(soundcloud_client_id="TOPSECRET")
    routes = {
        "api.soundcloud.com": status_response(500),
        IT_HOST: json_response("itunes_lookup.json"),
        AU_HOST: status_response(429),
    }
    client = make_client(routes, settings=settings, adapters=build_adapters(settings))
    resolve(client, ["sc_9847123", "it_697195462", "au_bVrd2zW", "sp_1"])
    # And an adapter whose exception message embeds a URL and a secret.
    client = make_client({}, adapters=[LeakyAdapter()])
    resolve(client, ["dz_1"])

    messages = [r.getMessage() for r in caplog.records]
    summaries = [m for m in messages if m.startswith("tracks resolve:")]
    assert len(summaries) == 2
    assert "requested=4 resolved=1 skipped=1" in summaries[0]
    assert "failed=2" in summaries[0]
    text = caplog.text
    for forbidden in (
        "http",
        "TOPSECRET",
        "client_id",
        "api.",
        "sc_9847123",
        "it_697195462",
        "au_bVrd2zW",
        "dz_1",
        "dzcdn",
        "RuntimeError",
        "Traceback",
    ):
        assert forbidden not in text, forbidden


async def test_cancelling_the_request_cancels_pending_lookups():
    started = asyncio.Event()
    cancelled: list[bool] = []

    async def hang(request):
        started.set()
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            cancelled.append(True)
            raise
        return httpx.Response(500)

    async with routed_client({DZ_HOST: hang}) as client:
        task = asyncio.create_task(
            resolve_track_ids(
                ["dz_1"],
                [DeezerAdapter(make_settings())],
                client,
                short(source_timeout_sec=20.0, tracks_resolve_deadline_sec=20.0),
                FeatureIndex.empty(),
            )
        )
        await started.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert cancelled == [True]
