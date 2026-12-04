import asyncio
import logging

import httpx
import pytest
from fastapi.testclient import TestClient
from helpers import FIXTURES, json_response, make_settings, routed_client, status_response

from app.aggregator.adapters import build_adapters
from app.config import get_settings
from app.dataset import DatasetRow, FeatureIndex
from app.main import app
from app.routers.search import get_adapters, get_feature_index, get_http_client

ALL_OK = {
    "api.deezer.com": json_response("deezer_search.json"),
    "itunes.apple.com": json_response("itunes_search.json"),
    "api.audius.co": json_response("audius_search.json"),
}


@pytest.fixture
def make_client():
    clients: list[TestClient] = []

    def factory(routes, index: FeatureIndex | None = None) -> TestClient:
        settings = make_settings()
        mock = routed_client(routes)
        app.dependency_overrides[get_feature_index] = lambda: index or FeatureIndex.empty()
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


def dataset_row(artist: str, title: str, **overrides) -> DatasetRow:
    data = {
        "dataset_id": "r",
        "artist": artist,
        "title": title,
        "energy": 0.8,
        "valence": 0.6,
        "tempo": 120.0,
        "danceability": 0.9,
        "tags": ["Dance", "electro"],
    }
    data.update(overrides)
    return DatasetRow(**data)


def test_search_enriches_matching_tracks_only(make_client):
    # Matches the Deezer track despite its "(feat. ...)" suffix. The iTunes
    # track has no entry.
    index = FeatureIndex.from_rows([dataset_row("daft punk", "Instant Crush")])
    tracks = make_client(ALL_OK, index).get("/search", params={"q": "x"}).json()["tracks"]
    by_id = {t["track_id"]: t for t in tracks}
    assert by_id["dz_67238732"]["audio_features"] == {
        "energy": 0.8,
        "valence": 0.6,
        "tempo": 120.0,
    }
    assert by_id["dz_67238732"]["tags"] == ["Dance", "electro"]
    assert "danceability" not in by_id["dz_67238732"]["audio_features"]
    assert "danceability" not in by_id["dz_67238732"]
    assert by_id["it_697195462"]["audio_features"] is None
    assert by_id["it_697195462"]["tags"] == ["Dance"]
    assert by_id["au_bVrd2zW"]["audio_features"] is None
    # Order and the rest of the payload are unchanged.
    assert [t["track_id"] for t in tracks] == ["dz_67238732", "it_697195462", "au_bVrd2zW"]
    assert by_id["dz_67238732"]["source_badge"] == "via Deezer"


def test_search_ambiguous_dataset_match_stays_null(make_client):
    index = FeatureIndex.from_rows(
        [
            dataset_row("Daft Punk", "One More Time", dataset_id="a"),
            dataset_row("Daft Punk", "One More Time (feat. X)", dataset_id="b"),
        ]
    )
    tracks = make_client(ALL_OK, index).get("/search", params={"q": "x"}).json()["tracks"]
    assert all(t["audio_features"] is None for t in tracks)


def test_search_without_index_is_unchanged(make_client):
    with_empty = make_client(ALL_OK).get("/search", params={"q": "x"}).json()
    assert all(t["audio_features"] is None for t in with_empty["tracks"])
    assert [t["tags"] for t in with_empty["tracks"]] == [[], ["Dance"], ["Dubstep", "Energizing"]]


def test_search_falls_back_to_no_enrichment_when_state_has_no_index(make_client, monkeypatch):
    client = make_client(ALL_OK)
    del app.dependency_overrides[get_feature_index]
    monkeypatch.setattr(app.state, "feature_index", FeatureIndex.empty(), raising=False)
    monkeypatch.delattr(app.state, "feature_index")
    tracks = client.get("/search", params={"q": "x"}).json()["tracks"]
    assert len(tracks) == 3
    assert all(t["audio_features"] is None for t in tracks)


@pytest.fixture
def lifespan_settings(monkeypatch):
    """Return a setter for the settings the lifespan reads.

    The lifespan stores the index on the shared `app.state`, so monkeypatch
    restores (or removes) it afterwards to keep other tests unaffected.
    """
    from app import main

    monkeypatch.setattr(app.state, "feature_index", FeatureIndex.empty(), raising=False)

    def use(**kwargs) -> None:
        monkeypatch.setattr(main, "settings", make_settings(**kwargs))

    return use


def test_lifespan_with_bad_dataset_path_still_starts(lifespan_settings, tmp_path, caplog):
    missing = tmp_path / "private-dir" / "missing.csv"
    lifespan_settings(dataset_path=missing)
    caplog.set_level(logging.DEBUG)
    with TestClient(app) as client:
        assert client.get("/health").status_code == 200
        assert len(app.state.feature_index) == 0
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert "missing.csv" in warnings[0].getMessage()
    assert "private-dir" not in caplog.text


def test_lifespan_with_unsupported_dataset_still_starts(lifespan_settings, tmp_path):
    path = tmp_path / "data.parquet"
    path.write_bytes(b"PAR1")
    lifespan_settings(dataset_path=path)
    with TestClient(app) as client:
        assert client.get("/health").status_code == 200
        assert len(app.state.feature_index) == 0


def test_lifespan_without_dataset_path_has_empty_index(lifespan_settings):
    lifespan_settings()
    with TestClient(app):
        assert len(app.state.feature_index) == 0


def test_lifespan_loads_dataset_into_state(lifespan_settings):
    lifespan_settings(dataset_path=FIXTURES / "dataset_sample.csv")
    with TestClient(app):
        index = app.state.feature_index
        assert len(index) == 30
        found = index.lookup("Velvet Comet", "Glass Hours")
        assert found is not None and found.dataset_id == "ds1"


def test_lifespan_builds_vector_index_from_the_same_rows(lifespan_settings, monkeypatch):
    monkeypatch.setattr(app.state, "vector_index", None, raising=False)
    lifespan_settings(dataset_path=FIXTURES / "dataset_sample.csv")
    with TestClient(app):
        vector_index = app.state.vector_index
        assert vector_index is not None
        assert len(vector_index) == 32


def test_lifespan_without_dataset_has_no_vector_index(lifespan_settings, monkeypatch):
    monkeypatch.setattr(app.state, "vector_index", "stale", raising=False)
    lifespan_settings()
    with TestClient(app) as client:
        assert app.state.vector_index is None
        assert client.get("/health").status_code == 200


def test_lifespan_with_bad_dataset_has_no_vector_index(lifespan_settings, tmp_path, monkeypatch):
    monkeypatch.setattr(app.state, "vector_index", "stale", raising=False)
    lifespan_settings(dataset_path=tmp_path / "missing.csv")
    with TestClient(app) as client:
        assert app.state.vector_index is None
        assert client.get("/health").status_code == 200


def test_lifespan_configures_logging_with_the_setting_before_loading_the_dataset(
    lifespan_settings, monkeypatch
):
    from app import main

    calls: list[tuple[str, str]] = []
    monkeypatch.setattr(main, "configure_logging", lambda level="INFO": calls.append(("log", level)))
    original = main.load_rows_safe

    def spy(path):
        calls.append(("load", ""))
        return original(path)

    monkeypatch.setattr(main, "load_rows_safe", spy)
    lifespan_settings(dataset_path=FIXTURES / "dataset_sample.csv", log_level="debug")
    with TestClient(app):
        pass
    assert calls == [("log", "DEBUG"), ("load", "")]


def test_startup_info_lines_reach_the_app_handler(lifespan_settings, monkeypatch):
    import io

    from app import main
    from app.logging_config import configure_logging

    stream = io.StringIO()

    def configure(level="INFO"):
        configure_logging(level)
        (handler,) = [
            h for h in logging.getLogger("app").handlers if getattr(h, "_mixtape_owned", False)
        ]
        handler.setStream(stream)

    monkeypatch.setattr(main, "configure_logging", configure)
    lifespan_settings(dataset_path=FIXTURES / "dataset_sample.csv")
    with TestClient(app):
        pass
    text = stream.getvalue()
    assert "INFO app.dataset.loader: dataset dataset_sample.csv: 32 valid, 0 skipped" in text
    assert "INFO app.dataset.index: dataset index ready:" in text
    assert "INFO app.recommender.index: vector index ready:" in text


@pytest.mark.parametrize("failing", ["feature_index_from_rows", "build_vector_index"])
def test_lifespan_with_a_failing_index_build_starts_with_empty_indexes(
    lifespan_settings, monkeypatch, caplog, failing
):
    from app import main

    def boom(rows):
        raise RuntimeError("secret detail")

    monkeypatch.setattr(main, failing, boom)
    monkeypatch.setattr(app.state, "vector_index", "stale", raising=False)
    lifespan_settings(dataset_path=FIXTURES / "dataset_sample.csv")
    caplog.set_level(logging.DEBUG)
    with TestClient(app) as client:
        assert client.get("/health").status_code == 200
        assert app.state.vector_index is None
        assert len(app.state.feature_index) == 0
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    message = warnings[0].getMessage()
    assert "dataset_sample.csv" in message and "RuntimeError" in message
    assert "secret detail" not in caplog.text
    assert str(FIXTURES) not in caplog.text


def test_lifespan_survives_vector_index_failure(lifespan_settings, monkeypatch):
    from app import recommender

    def boom(rows):
        raise RuntimeError("faiss exploded")

    monkeypatch.setattr(recommender.index.VectorIndex, "from_rows", staticmethod(boom))
    monkeypatch.setattr(app.state, "vector_index", "stale", raising=False)
    lifespan_settings(dataset_path=FIXTURES / "dataset_sample.csv")
    with TestClient(app) as client:
        assert app.state.vector_index is None
        assert len(app.state.feature_index) == 30
        assert client.get("/health").status_code == 200
