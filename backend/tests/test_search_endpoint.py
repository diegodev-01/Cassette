import asyncio

import httpx
import pytest
from fastapi.testclient import TestClient
from helpers import json_response, make_settings, routed_client, status_response

from app.aggregator.adapters import build_adapters
from app.config import get_settings
from app.main import app
from app.routers.search import get_adapters, get_http_client

ALL_OK = {
    "api.deezer.com": json_response("deezer_search.json"),
    "itunes.apple.com": json_response("itunes_search.json"),
    "api.audius.co": json_response("audius_search.json"),
}


@pytest.fixture
def make_client():
    clients: list[TestClient] = []

    def factory(routes) -> TestClient:
        settings = make_settings()
        mock = routed_client(routes)
        app.dependency_overrides[get_settings] = lambda: settings
        app.dependency_overrides[get_http_client] = lambda: mock
        app.dependency_overrides[get_adapters] = lambda: build_adapters(settings)
        return TestClient(app)

    yield factory
    app.dependency_overrides.clear()


def test_search_happy_path(make_client):
    response = make_client(ALL_OK).get("/search", params={"q": "daft punk"})
    assert response.status_code == 200
    tracks = response.json()["tracks"]
    assert [t["track_id"] for t in tracks] == ["dz_67238732", "it_697195462", "au_bVrd2zW"]
    first = tracks[0]
    assert set(first) == {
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
    assert first["source"] == "Deezer"
    assert first["source_badge"] == "via Deezer"
    assert first["playback"]["type"] == "preview"
    assert first["duration_sec"] == 337
    assert first["audio_features"] is None


def test_search_limit_caps_results(make_client):
    response = make_client(ALL_OK).get("/search", params={"q": "x", "limit": 2})
    assert len(response.json()["tracks"]) == 2


def test_search_all_sources_failing_returns_200_empty(make_client):
    routes = {host: status_response(500) for host in ALL_OK}
    response = make_client(routes).get("/search", params={"q": "x"})
    assert response.status_code == 200
    assert response.json() == {"tracks": []}


def test_search_source_timeout_does_not_fail_request(make_client):
    async def slow(request):
        await asyncio.sleep(5)
        return httpx.Response(200, json={})

    routes = {**ALL_OK, "api.deezer.com": slow, "api.audius.co": status_response(429)}
    response = make_client(routes).get("/search", params={"q": "x"})
    assert response.status_code == 200
    assert [t["source"] for t in response.json()["tracks"]] == ["iTunes"]


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"q": ""},
        {"q": "   "},
        {"q": "\t\n"},
        {"q": "x" * 201},
        {"q": "x", "limit": 0},
        {"q": "x", "limit": 51},
        {"q": "x", "limit": "abc"},
    ],
)
def test_search_invalid_params_return_422(make_client, params):
    assert make_client(ALL_OK).get("/search", params=params).status_code == 422


def test_search_query_with_surrounding_whitespace_is_accepted(make_client):
    response = make_client(ALL_OK).get("/search", params={"q": "  daft punk "})
    assert response.status_code == 200


def test_search_boundary_params_accepted(make_client):
    client = make_client(ALL_OK)
    assert client.get("/search", params={"q": "x" * 200, "limit": 50}).status_code == 200
    assert client.get("/search", params={"q": "x", "limit": 1}).status_code == 200


def test_lifespan_creates_and_closes_shared_client():
    with TestClient(app) as client:
        shared = app.state.http_client
        assert isinstance(shared, httpx.AsyncClient)
        assert not shared.is_closed
        assert {a.source.value for a in app.state.adapters} >= {"Deezer", "iTunes", "Audius"}
        assert client.get("/health").status_code == 200
    assert shared.is_closed
