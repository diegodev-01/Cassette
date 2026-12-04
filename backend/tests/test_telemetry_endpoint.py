import json

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.net.rate_limit import RateLimiter
from app.telemetry import MemoryTelemetryStore
from app.telemetry.items import ATTRIBUTES
from app.telemetry.models import MAX_BODY_BYTES

IP = "198.51.100.23"
HEADERS = {"X-Forwarded-For": IP, "User-Agent": "Mozilla/5.0 (X11)"}

PLAYED = {
    "event": "track_played",
    "track_id": "dz_3135556",
    "side": "B",
    "origin": "live",
    "intent": "PLOT_TWIST",
    "language": "es",
    "preview": True,
}
SHARED = {
    "event": "tape_shared",
    "method": "qr_png",
    "format": "C-90",
    "side_a_count": 12,
    "side_b_count": 14,
    "languages": ["en", "es"],
}


@pytest.fixture
def store():
    store = MemoryTelemetryStore()
    app.state.telemetry = store
    return store


@pytest.fixture
def client(store):
    return TestClient(app)


def post(client, body, headers=None, raw: bytes | None = None):
    data = raw if raw is not None else json.dumps(body).encode()
    return client.post(
        "/telemetry", content=data, headers={"Content-Type": "application/json", **(headers or {}), **HEADERS}
    )


def test_track_played_is_accepted_and_recorded(client, store):
    response = post(client, PLAYED)
    assert response.status_code == 202
    assert response.json() == {"accepted": True}
    assert store.events == [
        {
            "event": "track_played",
            "ti": "dz_3135556",
            "sd": "B",
            "pv": True,
            "o": "l",
            "i": "PLOT_TWIST",
            "la": "es",
        }
    ]


def test_tape_shared_is_accepted_and_recorded(client, store):
    assert post(client, SHARED).status_code == 202
    assert store.events == [
        {
            "event": "tape_shared",
            "mt": "qr_png",
            "fm": "C-90",
            "na": 12,
            "nb": 14,
            "lg": "en,es",
        }
    ]


def test_optional_fields_may_be_null_or_missing(client, store):
    minimal = {"event": "track_played", "track_id": "sc_9847123", "side": "A", "preview": False}
    assert post(client, minimal).status_code == 202
    assert post(client, {**minimal, "origin": None, "intent": None, "language": None}).status_code == 202
    short = {k: v for k, v in SHARED.items() if k != "languages"}
    assert post(client, short).status_code == 202
    assert store.events[0] == store.events[1] == {
        "event": "track_played", "ti": "sc_9847123", "sd": "A", "pv": False,
    }
    assert store.events[2]["lg"] == "any"


def test_recorded_events_use_allowed_attributes_only(client, store):
    post(client, PLAYED)
    post(client, SHARED)
    for event in store.events:
        assert set(event) <= ATTRIBUTES
    text = json.dumps(store.events)
    assert IP not in text and "Mozilla" not in text and "testclient" not in text


@pytest.mark.parametrize("method", [
    "copy_bar", "copy_modal", "qr_svg", "qr_png", "native_share",
    "email", "whatsapp", "telegram", "x", "nfc",
])
def test_every_share_method_is_accepted(client, store, method):
    assert post(client, {**SHARED, "method": method}).status_code == 202
    assert store.events[-1]["mt"] == method


@pytest.mark.parametrize(
    "body",
    [
        {**PLAYED, "extra": "x"},
        {**PLAYED, "title": "Song"},
        {**SHARED, "user_id": "abc"},
        {**PLAYED, "event": "page_view"},
        {k: v for k, v in PLAYED.items() if k != "event"},
        {**PLAYED, "track_id": "dz_../etc"},
        {**PLAYED, "track_id": "xx_123"},
        {**PLAYED, "track_id": "https://example.com/a.mp3"},
        {**PLAYED, "side": "C"},
        {**PLAYED, "origin": "elsewhere"},
        {**PLAYED, "intent": "FREE_TEXT"},
        {**PLAYED, "language": "xx"},
        {**PLAYED, "preview": "yes"},
        {k: v for k, v in PLAYED.items() if k != "preview"},
        {**SHARED, "method": "carrier_pigeon"},
        {**SHARED, "format": "C-120"},
        {**SHARED, "side_a_count": -1},
        {**SHARED, "side_b_count": 101},
        {**SHARED, "side_a_count": "3"},
        {**SHARED, "languages": ["en", "en"]},
        {**SHARED, "languages": ["en-US"]},
        [PLAYED],
        "text",
        None,
    ],
)
def test_bad_bodies_get_422_and_are_not_recorded_or_echoed(client, store, body):
    response = post(client, body)
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid event"}
    assert store.events == []


@pytest.mark.parametrize("raw", [b"", b"not json", b"{", b'{"event": "track_played",}'])
def test_malformed_json_gets_422(client, store, raw):
    response = post(client, None, raw=raw)
    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid event"}
    assert store.events == []


def test_the_response_never_echoes_input(client, store):
    secret = "hunter2-very-private"
    response = post(client, {**PLAYED, "note": secret})
    assert secret not in response.text


def test_a_body_over_one_kb_is_refused(client, store):
    padded = {**PLAYED, "preview": True, "pad": "x" * MAX_BODY_BYTES}
    response = post(client, padded)
    assert response.status_code == 413
    assert response.json() == {"detail": "Payload too large"}
    assert store.events == []


def test_a_body_of_exactly_one_kb_is_read(client, store):
    base = json.dumps(PLAYED).encode()
    padded = base[:-1] + b" " * (MAX_BODY_BYTES - len(base)) + b"}"
    assert len(padded) == MAX_BODY_BYTES
    assert post(client, None, raw=padded).status_code == 202


def test_the_size_is_checked_without_a_content_length_too(client, store):
    def chunks():
        yield b'{"event": "track_played", "pad": "'
        for _ in range(5):
            yield b"x" * 400
        yield b'"}'

    response = client.post(
        "/telemetry", content=chunks(), headers={"Content-Type": "application/json", **HEADERS}
    )
    assert response.status_code == 413
    assert store.events == []


def test_a_false_content_length_header_is_refused_before_reading(client, store):
    response = client.post(
        "/telemetry",
        content=b"{}",
        headers={"Content-Type": "application/json", "Content-Length": str(MAX_BODY_BYTES + 1), **HEADERS},
    )
    assert response.status_code in (400, 413)
    assert store.events == []


@pytest.mark.parametrize(
    "header",
    [{"Sec-GPC": "1"}, {"DNT": "1"}, {"X-Cassette-Telemetry": "off"}],
)
def test_opt_out_returns_not_accepted_and_records_nothing(client, store, header):
    response = post(client, PLAYED, headers=header)
    assert response.status_code == 202
    assert response.json() == {"accepted": False}
    assert store.events == []


def test_an_opted_out_bad_body_is_still_a_422(client, store):
    assert post(client, {"event": "x"}, headers={"DNT": "1"}).status_code == 422


def test_it_is_rate_limited_under_the_telemetry_group(client, store):
    app.state.rate_limiter = RateLimiter({"telemetry": 3}, trusted_hops=1)
    statuses = [post(client, PLAYED).status_code for _ in range(5)]
    assert statuses == [202, 202, 202, 429, 429]
    refused = post(client, PLAYED)
    assert refused.json() == {"detail": "Too many requests"}
    assert int(refused.headers["retry-after"]) >= 1
    assert len(store.events) == 3


def test_the_telemetry_group_is_independent_of_the_others(client, store):
    app.state.rate_limiter = RateLimiter({"telemetry": 1, "search": 1}, trusted_hops=1)
    assert post(client, PLAYED).status_code == 202
    assert post(client, PLAYED).status_code == 429
    assert app.state.rate_limiter.check("search", IP).allowed


def test_the_rate_limit_runs_before_the_body_is_read(client, store):
    app.state.rate_limiter = RateLimiter({"telemetry": 1}, trusted_hops=1)
    assert post(client, None, raw=b"junk").status_code == 422
    assert post(client, None, raw=b"junk").status_code == 429


def test_a_failing_store_does_not_change_the_response(client):
    class Exploding:
        def record(self, event):
            raise RuntimeError("down")

    app.state.telemetry = Exploding()
    response = post(client, PLAYED)
    assert response.status_code == 202 and response.json() == {"accepted": True}


def test_without_a_store_it_still_answers_202(client):
    del app.state.telemetry
    assert post(client, PLAYED).status_code == 202


def test_get_is_not_allowed(client):
    assert client.get("/telemetry").status_code == 405
