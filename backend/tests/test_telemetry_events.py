"""Telemetry events of `/recommend-side-b` and `/recommend-side-b/replace`, and their privacy."""

import json
from datetime import UTC, datetime

import pytest
from fastapi import BackgroundTasks
from fastapi.testclient import TestClient
from helpers import make_settings
from test_recommend_side_b import CatalogAdapter, catalog_for, playable
from test_replace_side_b import b_track, request_body, side_b
from test_side_b_live import catalog_transport, dataset, side_a

from app.config import get_settings
from app.dataset import FeatureIndex
from app.main import app
from app.models.side_b import (
    EstimatedBy,
    LanguageMix,
    ProfileMatch,
    RecommendSideBResponse,
    SideBEntry,
    SourceMix,
)
from app.models.track import Source
from app.recommender import VectorIndex
from app.recommender.models import FallbackReason, Intent, Origin, SideBTelemetry
from app.routers import side_b as side_b_router
from app.routers.search import get_adapters, get_feature_index, get_http_client, get_vector_index
from app.telemetry import MemoryTelemetryStore, NullTelemetryStore
from app.telemetry.events import MAX_EVENT_TRACKS, side_b_generated
from app.telemetry.items import ATTRIBUTES, build_item, item_size

IP = "203.0.113.77"
FORBIDDEN_FRAGMENTS = (
    IP,
    "testclient",
    "Mozilla",
    "http",
    "cdn.example.com",
    "Slipknot",
    "Korn",
    "Psychosocial",
    "Freak on a Leash",
    "B Artist",
    "B Song",
    "Duality",
)
SIDE_B = "/recommend-side-b"
REPLACE = "/recommend-side-b/replace"
HEADERS = {"X-Forwarded-For": IP, "User-Agent": "Mozilla/5.0 (X11)", "Referer": "https://x.example/p"}


def side_b_body(**extra) -> dict:
    return {
        "side_a_tracks": [t.model_dump(mode="json") for t in side_a()],
        "intent": "SAME_VIBE",
        "max_side_sec": 1800,
        **extra,
    }


@pytest.fixture
def endpoint():
    store = MemoryTelemetryStore()

    def factory(http_client=None, settings=None, telemetry_store=None) -> TestClient:
        rows = dataset()
        app.dependency_overrides[get_settings] = lambda: settings or make_settings()
        app.dependency_overrides[get_http_client] = lambda: http_client
        app.dependency_overrides[get_adapters] = lambda: [CatalogAdapter(catalog_for(rows))]
        app.dependency_overrides[get_feature_index] = lambda: FeatureIndex.from_rows(rows)
        app.dependency_overrides[get_vector_index] = lambda: VectorIndex.from_rows(rows)
        app.state.telemetry = telemetry_store if telemetry_store is not None else store
        return TestClient(app)

    factory.store = store  # type: ignore[attr-defined]
    yield factory
    app.dependency_overrides.clear()


def assert_anonymous(events: list[dict]) -> None:
    """No attribute outside the allow-list, and no IP, title, artist or URL in any value."""
    text = json.dumps(events)
    for event in events:
        assert set(event) <= ATTRIBUTES
        item, dropped = build_item(event, datetime.now(UTC), 180)
        assert dropped == 0
        assert item_size(item) < 1000
    for fragment in FORBIDDEN_FRAGMENTS:
        assert fragment not in text, fragment


# --- side_b_generated ----------------------------------------------------------------


def test_side_b_generated_carries_the_documented_fields(endpoint):
    seen: list = []
    client = endpoint(catalog_transport(seen))
    response = client.post(SIDE_B, json=side_b_body(languages=["en", "es"]), headers=HEADERS)
    assert response.status_code == 200
    body = response.json()
    [event] = endpoint.store.events
    assert event["event"] == "side_b_generated"
    assert event["i"] == "SAME_VIBE"
    assert event["lg"] == "en,es"
    assert event["ms"] == 1800
    assert event["rg"] is False
    assert event["fb"] == body["fallback_reason"]
    assert event["n"] == len(body["side_b_tracks"])
    match = body["profile_match"]
    assert event["pm"] == {
        "ex": match["exact"],
        "ar": match["estimated_by"]["artist"],
        "ge": match["estimated_by"]["genre"],
        "de": match["estimated_by"]["default"],
        "ig": match["ignored"],
    }
    assert event["sm"] == {"l": body["source_mix"]["live"], "c": body["source_mix"]["catalog"]}
    mix = body["language_mix"]
    assert event["lm"] == {"in": mix["in_pool"], "un": mix["unknown"], "out": mix["out_of_pool"]}
    expected = []
    for entry in body["side_b_tracks"]:
        code = f"{entry['track']['track_id']}:{entry['origin'][0]}"
        expected.append(f"{code}:{entry['language']}" if entry["language"] else code)
    assert event["tr"] == expected
    assert body["side_b_tracks"], "the fixture should produce tracks"


def test_side_b_generated_genres_and_profile_are_rounded_and_small(endpoint):
    client = endpoint(catalog_transport([]))
    client.post(SIDE_B, json=side_b_body(), headers=HEADERS)
    [event] = endpoint.store.events
    assert 1 <= len(event["g"]) <= 3
    for genre, weight in event["g"].items():
        assert weight == round(weight, 2) and 0 < weight <= 1
    assert set(event["f"]) == {"e", "v", "t"}
    assert event["f"]["e"] == round(event["f"]["e"], 2)
    assert event["f"]["v"] == round(event["f"]["v"], 2)
    assert isinstance(event["f"]["t"], int)
    assert_anonymous(endpoint.store.events)


def test_the_regenerate_flag_follows_exclude_track_ids(endpoint):
    client = endpoint(None)
    client.post(SIDE_B, json=side_b_body(), headers=HEADERS)
    client.post(SIDE_B, json=side_b_body(exclude_track_ids=["dz_1"]), headers=HEADERS)
    assert [e["rg"] for e in endpoint.store.events] == [False, True]
    assert "dz_1" not in json.dumps(endpoint.store.events)


def test_an_empty_result_is_recorded_with_its_reason(endpoint):
    # No http client: live is off, so a live-only Side B has nothing to return.
    client = endpoint(None)
    app.dependency_overrides[get_vector_index] = lambda: None
    response = client.post(SIDE_B, json=side_b_body(), headers=HEADERS)
    assert response.json()["reason"] == "no_candidates"
    [event] = endpoint.store.events
    assert event["rs"] == "no_candidates"
    assert event["cat"] == 0
    assert event["tr"] == [] and event["n"] == 0
    # The live-only profile exists, so the features are reported.
    assert "f" in event


def test_events_carry_no_identifying_data(endpoint):
    client = endpoint(catalog_transport([]))
    client.post(SIDE_B, json=side_b_body(), headers=HEADERS)
    client.post(REPLACE, json=request_body(), headers=HEADERS)
    assert len(endpoint.store.events) == 2
    assert_anonymous(endpoint.store.events)


def test_the_event_lists_at_most_30_tracks():
    entries = [
        SideBEntry(
            track=playable(Source.DEEZER, str(i), "Band", "Song"),
            explainability_note="n",
            origin=Origin.LIVE if i % 2 else Origin.CATALOG,
            language="en" if i % 3 else None,
        )
        for i in range(40)
    ]
    response = RecommendSideBResponse(
        side_b_tracks=entries,
        profile_match=ProfileMatch(
            exact=1, estimated=0, ignored=0, estimated_by=EstimatedBy(artist=0, genre=0, default=0)
        ),
        source_mix=SourceMix(live=20, catalog=20),
        fallback_reason=FallbackReason.NONE,
        language_mix=LanguageMix(in_pool=40, unknown=0, out_of_pool=0),
    )
    event = side_b_generated(
        SideBTelemetry(Intent.SAME_VIBE, "any", (("rock", 0.456),), {"energy": 0.5, "valence": 0.5, "tempo": 120.4}),
        response,
        1800,
        regenerate=False,
    )
    assert len(event["tr"]) == MAX_EVENT_TRACKS == 30
    assert event["n"] == 40
    assert event["tr"][0] == "dz_0:c" and event["tr"][1] == "dz_1:l:en"
    assert event["g"] == {"rock": 0.46} and event["f"]["t"] == 120


# --- track_replaced ------------------------------------------------------------------


def test_track_replaced_with_a_replacement(endpoint):
    client = endpoint(None)
    current = side_b(6)
    body = request_body(current=current, index=2, languages=["en"])
    response = client.post(REPLACE, json=body, headers=HEADERS).json()
    assert response["entry"] is not None
    [event] = endpoint.store.events
    entry = response["entry"]
    code = f"{entry['track']['track_id']}:{entry['origin'][0]}"
    assert event == {
        "event": "track_replaced",
        "i": "SAME_VIBE",
        "lg": "en",
        "rj": current[2].track_id,
        "ix": 2,
        "pm": event["pm"],
        "fb": response["fallback_reason"],
        "cat": 1,
        "rp": f"{code}:{entry['language']}" if entry["language"] else code,
    }
    assert set(event["pm"]) == {"ex", "ar", "ge", "de", "ig"}
    assert_anonymous(endpoint.store.events)


def test_track_replaced_without_a_replacement(endpoint):
    client = endpoint(None)
    current = [b_track(0), *[b_track(i, duration=340) for i in range(1, 6)]]
    response = client.post(REPLACE, json=request_body(current=current, index=0), headers=HEADERS)
    assert response.json()["reason"] == "no_replacement"
    [event] = endpoint.store.events
    assert event["rs"] == "no_replacement" and "rp" not in event
    assert event["rj"] == current[0].track_id and event["ix"] == 0
    assert event["lg"] == "any"


def test_a_live_replacement_is_marked_live(endpoint):
    client = endpoint(catalog_transport([]))
    for _ in range(5):
        client.post(REPLACE, json=request_body(), headers=HEADERS)
    origins = {e["rp"].split(":")[1] for e in endpoint.store.events if "rp" in e}
    assert "l" in origins


# --- opt-out -------------------------------------------------------------------------


@pytest.mark.parametrize(
    "header",
    [
        {"Sec-GPC": "1"},
        {"DNT": "1"},
        {"X-Cassette-Telemetry": "off"},
        {"X-Cassette-Telemetry": " OFF "},
        {"Sec-GPC": "1", "DNT": "0"},
    ],
)
@pytest.mark.parametrize("path", [SIDE_B, REPLACE])
def test_opt_out_headers_record_nothing(endpoint, path, header):
    client = endpoint(None)
    body = side_b_body() if path == SIDE_B else request_body()
    assert client.post(path, json=body, headers={**HEADERS, **header}).status_code == 200
    assert endpoint.store.events == []


@pytest.mark.parametrize(
    "header", [{"Sec-GPC": "0"}, {"DNT": "0"}, {"X-Cassette-Telemetry": "on"}, {}]
)
def test_other_header_values_do_not_opt_out(endpoint, header):
    client = endpoint(None)
    client.post(SIDE_B, json=side_b_body(), headers={**HEADERS, **header})
    assert len(endpoint.store.events) == 1


def test_cors_allows_the_opt_out_header():
    origin = "http://localhost:5173"
    response = TestClient(app).options(
        SIDE_B,
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, x-cassette-telemetry",
        },
    )
    assert response.status_code == 200
    assert "x-cassette-telemetry" in response.headers["access-control-allow-headers"].lower()


# --- fail-safe -----------------------------------------------------------------------


class ExplodingStore:
    def record(self, event):
        raise RuntimeError("store is down")


def test_a_failing_store_does_not_change_the_response(endpoint):
    healthy = endpoint(None).post(REPLACE, json=request_body(), headers=HEADERS)
    broken = endpoint(None, telemetry_store=ExplodingStore()).post(
        REPLACE, json=request_body(), headers=HEADERS
    )
    assert broken.status_code == healthy.status_code == 200
    assert set(broken.json()) == set(healthy.json())
    side_b_response = endpoint(None, telemetry_store=ExplodingStore()).post(
        SIDE_B, json=side_b_body(), headers=HEADERS
    )
    assert side_b_response.status_code == 200
    assert side_b_response.json()["side_b_tracks"]


def test_a_failure_building_the_event_does_not_change_the_response(endpoint, monkeypatch):
    def broken(*args, **kwargs):
        raise ValueError("cannot build")

    monkeypatch.setattr(side_b_router, "side_b_generated", broken)
    monkeypatch.setattr(side_b_router, "track_replaced", broken)
    client = endpoint(None)
    assert client.post(SIDE_B, json=side_b_body(), headers=HEADERS).status_code == 200
    assert client.post(REPLACE, json=request_body(), headers=HEADERS).status_code == 200
    assert endpoint.store.events == []


def test_no_store_on_the_app_means_no_recording(endpoint):
    client = endpoint(None)
    del app.state.telemetry
    assert client.post(SIDE_B, json=side_b_body(), headers=HEADERS).status_code == 200


def test_a_null_store_gets_no_event_built(endpoint, monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("not built for a null store")

    monkeypatch.setattr(side_b_router, "side_b_generated", forbidden)
    client = endpoint(None, telemetry_store=NullTelemetryStore())
    assert client.post(SIDE_B, json=side_b_body(), headers=HEADERS).status_code == 200


def test_recording_is_deferred_to_a_background_task(endpoint, monkeypatch):
    """The response is complete before `record` is called: it only runs as a task."""
    queued: list = []
    monkeypatch.setattr(
        BackgroundTasks, "add_task", lambda self, func, *args, **kwargs: queued.append((func, args))
    )
    client = endpoint(None)
    response = client.post(SIDE_B, json=side_b_body(), headers=HEADERS)
    assert response.status_code == 200 and response.json()["side_b_tracks"]
    assert endpoint.store.events == []
    [(func, args)] = queued
    func(*args)
    assert len(endpoint.store.events) == 1
    assert endpoint.store.events[0]["event"] == "side_b_generated"


def test_the_build_side_b_signature_still_returns_only_the_response():
    import inspect

    from app.recommender.resolve import build_side_b, build_side_b_with_telemetry

    plain = inspect.signature(build_side_b)
    assert plain.return_annotation is RecommendSideBResponse
    assert plain.parameters == inspect.signature(build_side_b_with_telemetry).parameters
