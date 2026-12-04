import json
import logging
import re
from datetime import UTC, datetime
from pathlib import Path

import pytest
from botocore.exceptions import ClientError, ConnectTimeoutError, EndpointConnectionError
from fastapi.testclient import TestClient
from helpers import make_settings
from pydantic import ValidationError

from app import main
from app.telemetry import (
    DynamoTelemetryStore,
    MemoryTelemetryStore,
    NullTelemetryStore,
    build_telemetry_store,
)
from app.telemetry.dynamo import _default_client
from app.telemetry.items import (
    ATTRIBUTES,
    ENVELOPE,
    MAX_ITEM_BYTES,
    SCHEMA_VERSION,
    build_item,
    fit_item,
    item_size,
    to_dynamo,
)

NOW = datetime(2026, 12, 4, 14, 38, 19, 123456, tzinfo=UTC)
TRACK_ID = "dz_3135556"


class Clock:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


class FakeDynamo:
    """Stands in for the boto3 client: records `put_item` calls, optionally fails."""

    def __init__(self, error: Exception | None = None) -> None:
        self.calls: list[dict] = []
        self.error = error

    def put_item(self, **kwargs):
        self.calls.append(kwargs)
        if self.error is not None:
            raise self.error
        return {}


def played(**extra) -> dict:
    return {"event": "track_played", "ti": TRACK_ID, "sd": "B", "pv": True, **extra}


def make_store(client=None, *, clock=None, **kwargs) -> tuple[DynamoTelemetryStore, FakeDynamo]:
    client = client if client is not None else FakeDynamo()
    clock = clock or Clock()
    store = DynamoTelemetryStore(
        "cassette-telemetry",
        "us-east-1",
        client=client,
        clock=clock,
        now=lambda: NOW,
        **kwargs,
    )
    return store, client


def big_side_b_event(track_id_len: int = 64, count: int = 30) -> dict:
    """The largest `side_b_generated` event: 30 tracks with the longest ids."""
    ids = [f"dz_{str(i).zfill(track_id_len - 3)}" for i in range(count)]
    return {
        "event": "side_b_generated",
        "i": "DEEP_CUT_DISCOVERY",
        "lg": "en,es,pt,fr,it,de,ja,ko,zh,ru,ar,hi",
        "ms": 2700,
        "rg": True,
        "g": {"hip hop": 0.45, "electronic": 0.35, "rock": 0.2},
        "f": {"e": 0.55, "v": 0.31, "t": 128},
        "pm": {"ex": 100, "ar": 100, "ge": 100, "de": 100, "ig": 100},
        "sm": {"l": 30, "c": 30},
        "fb": "live_rate_limited",
        "lm": {"in": 30, "un": 30, "out": 30},
        "n": count,
        "tr": [f"{track_id}:l:en" for track_id in ids],
        "rs": "insufficient_audio_features",
    }


# --- the item ----------------------------------------------------------------------


def test_put_item_params():
    store, client = make_store(ttl_days=180)
    store.record(played(o="l", la="en"))
    [call] = client.calls
    assert set(call) == {"TableName", "Item"}
    assert call["TableName"] == "cassette-telemetry"
    item = call["Item"]
    assert item["pk"] == {"S": "DATE#2026-12-04"}
    assert re.fullmatch(
        r"2026-12-04T14:38:19\.123Z#[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}",
        item["sk"]["S"],
    )
    assert item["event"] == {"S": "track_played"}
    assert item["v"] == {"N": str(SCHEMA_VERSION)}
    stamp = int(NOW.timestamp())
    assert item["ts"] == {"N": str(stamp)}
    assert item["expires_at"] == {"N": str(stamp + 180 * 86400)}
    assert item["ti"] == {"S": TRACK_ID}
    assert item["pv"] == {"BOOL": True}


def test_the_day_key_is_utc():
    from datetime import timedelta, timezone

    late_local = datetime(2026, 12, 4, 23, 30, tzinfo=timezone(timedelta(hours=-5)))
    item, _ = build_item(played(), late_local, 180)
    assert item["pk"] == "DATE#2026-12-05"
    assert item["sk"].startswith("2026-12-05T04:30:00.000Z#")


def test_ttl_follows_the_setting():
    for days in (1, 30, 3650):
        item, _ = build_item(played(), NOW, days)
        assert item["expires_at"] - item["ts"] == days * 86400


def test_every_attribute_is_allowed_or_envelope():
    item, _ = build_item(big_side_b_event(), NOW, 180)
    assert set(item) <= ATTRIBUTES | ENVELOPE


def test_unknown_attributes_are_dropped_and_counted():
    store, client = make_store()
    store.record(
        played(ip="203.0.113.7", user_agent="Mozilla", title="Song", url="https://x", pk="evil")
    )
    [call] = client.calls
    assert set(call["Item"]) == {"pk", "sk", "event", "ti", "sd", "pv", "v", "ts", "expires_at"}
    assert call["Item"]["pk"] == {"S": "DATE#2026-12-04"}
    assert store.dropped_attributes == 5
    assert "203.0.113.7" not in json.dumps(call)


def test_an_event_cannot_override_the_envelope():
    item, _ = build_item(played(v=99, ts=1, expires_at=2, sk="x"), NOW, 180)
    assert item["v"] == SCHEMA_VERSION and item["ts"] == int(NOW.timestamp())
    assert item["expires_at"] != 2 and item["sk"] != "x"


def test_an_unknown_event_type_is_not_written():
    store, client = make_store()
    store.record({"event": "page_view", "ti": TRACK_ID})
    store.record({"ti": TRACK_ID})
    assert client.calls == []
    assert store.failed == 2


def test_numbers_are_sent_as_strings_and_nan_is_refused():
    assert to_dynamo(0.55) == {"N": "0.55"}
    assert to_dynamo(3) == {"N": "3"}
    assert to_dynamo(True) == {"BOOL": True}
    assert to_dynamo(["a"]) == {"L": [{"S": "a"}]}
    assert to_dynamo({"k": 1}) == {"M": {"k": {"N": "1"}}}
    with pytest.raises(ValueError):
        to_dynamo(float("nan"))


# --- the size guard ----------------------------------------------------------------


def test_a_typical_event_is_not_trimmed():
    event = big_side_b_event(track_id_len=11, count=30)
    item, _ = build_item(event, NOW, 180)
    assert item_size(item) < MAX_ITEM_BYTES
    assert fit_item(item) == item


def test_the_worst_case_event_is_written_under_one_kb():
    store, client = make_store()
    store.record(big_side_b_event())
    [call] = client.calls
    written = {name: _plain(value) for name, value in call["Item"].items()}
    assert item_size(written) < MAX_ITEM_BYTES
    assert store.dropped_size == 0
    # The longest track ids cannot all fit: the list was cut, the count kept.
    assert len(written["tr"]) < 30
    assert written["n"] == 30


def _plain(value):
    [(kind, inner)] = value.items()
    if kind == "S":
        return inner
    if kind == "N":
        return float(inner) if "." in inner else int(inner)
    if kind == "BOOL":
        return inner
    if kind == "L":
        return [_plain(v) for v in inner]
    if kind == "M":
        return {k: _plain(v) for k, v in inner.items()}
    return None


def test_trimming_order():
    item, _ = build_item(big_side_b_event(), NOW, 180)
    # Pretend the limit is tighter each time and watch what goes first.
    sizes = {}
    previous = None
    for limit in range(item_size(item) + 1, 0, -1):
        fitted = fit_item(item, limit)
        if fitted is None:
            break
        shape = (
            len(fitted.get("tr", [])),
            tuple(name for name in ("f", "g", "pm", "lm", "sm", "lg") if name not in fitted),
        )
        if shape != previous:
            sizes[shape] = limit
            previous = shape
    order = list(sizes)
    assert order[0] == (30, ())
    assert [shape[0] for shape in order[:4]] == [30, 20, 10, 5]
    # Then `tr`, `f`, `g`, `pm`, `lm`, `sm`, `lg` go one by one in that order.
    assert [shape[1] for shape in order[4:]] == [
        (),
        ("f",),
        ("f", "g"),
        ("f", "g", "pm"),
        ("f", "g", "pm", "lm"),
        ("f", "g", "pm", "lm", "sm"),
        ("f", "g", "pm", "lm", "sm", "lg"),
    ]
    assert [shape[0] for shape in order[4:]] == [0] * 7


def test_an_item_that_cannot_be_trimmed_is_never_written():
    store, client = make_store()
    store.record(played(la="x" * 2000))
    assert client.calls == []
    assert store.dropped_size == 1
    assert store.failed == 0


def test_the_input_item_is_not_changed_by_trimming():
    item, _ = build_item(big_side_b_event(), NOW, 180)
    before = json.dumps(item, sort_keys=True)
    fit_item(item)
    assert json.dumps(item, sort_keys=True) == before


# --- the write-rate guard ----------------------------------------------------------


def test_events_beyond_the_rate_are_dropped_and_counted():
    clock = Clock()
    store, client = make_store(max_writes_per_sec=4, clock=clock)
    for _ in range(10):
        store.record(played())
    assert len(client.calls) == 1
    assert store.dropped_rate == 9
    clock.now += 0.25
    store.record(played())
    assert len(client.calls) == 2
    clock.now += 0.1
    store.record(played())
    assert len(client.calls) == 2 and store.dropped_rate == 10


@pytest.mark.parametrize("rate", [1, 4, 20])
def test_writes_in_any_second_never_exceed_the_rate(rate):
    clock = Clock()
    store, client = make_store(max_writes_per_sec=rate, clock=clock)
    times: list[float] = []
    for _ in range(2000):
        before = len(client.calls)
        store.record(played())
        if len(client.calls) > before:
            times.append(clock.now)
        clock.now += 0.01
    assert times
    for start in times:
        in_window = [t for t in times if start <= t < start + 1.0]
        assert len(in_window) <= rate


def test_the_defaults_stay_inside_the_free_tier():
    """4 writes a second, each at most 1000 bytes (one write unit), under 5 WCU."""
    settings = make_settings()
    assert settings.telemetry_max_writes_per_sec == 4
    provisioned_wcu = 5
    assert settings.telemetry_max_writes_per_sec <= provisioned_wcu
    assert MAX_ITEM_BYTES < 1024

    clock = Clock()
    store, client = make_store(
        max_writes_per_sec=settings.telemetry_max_writes_per_sec, clock=clock
    )
    sizes: list[int] = []
    stamps: list[float] = []
    for _ in range(1000):
        before = len(client.calls)
        store.record(big_side_b_event())
        if len(client.calls) > before:
            call = client.calls[-1]
            sizes.append(item_size({k: _plain(v) for k, v in call["Item"].items()}))
            stamps.append(clock.now)
        clock.now += 0.005
    assert max(sizes) < MAX_ITEM_BYTES
    assert max(sum(1 for t in stamps if s <= t < s + 1.0) for s in stamps) <= 4


# --- failures ----------------------------------------------------------------------


def client_error(code: str, message: str = "boom") -> ClientError:
    return ClientError({"Error": {"Code": code, "Message": message}}, "PutItem")


@pytest.mark.parametrize(
    "error",
    [
        client_error("ProvisionedThroughputExceededException"),
        client_error("AccessDeniedException"),
        EndpointConnectionError(endpoint_url="https://dynamodb.us-east-1.amazonaws.com"),
        ConnectTimeoutError(endpoint_url="https://dynamodb.us-east-1.amazonaws.com"),
        TimeoutError("timed out"),
        RuntimeError("anything"),
    ],
)
def test_store_errors_are_swallowed_and_counted(error):
    store, client = make_store(FakeDynamo(error))
    store.record(played())
    assert len(client.calls) == 1
    assert store.failed == 1 and store.written == 0


def test_one_warning_per_minute_with_the_class_and_no_secrets(caplog):
    clock = Clock()
    secret = "AKIAIOSFODNN7EXAMPLE wJalrXUtnFEMI/K7MDENG"
    store, client = make_store(
        FakeDynamo(client_error("ProvisionedThroughputExceededException", secret)),
        clock=clock,
        max_writes_per_sec=20,
    )
    with caplog.at_level(logging.INFO, logger="app.telemetry"):
        for _ in range(5):
            store.record(played())
            clock.now += 0.1
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    message = warnings[0].getMessage()
    assert "ClientError" in message
    assert "ProvisionedThroughputExceededException" in message
    assert secret not in caplog.text and "AKIA" not in caplog.text
    assert "cassette-telemetry" not in caplog.text
    assert store.failed == 5
    clock.now += 61
    with caplog.at_level(logging.INFO, logger="app.telemetry"):
        store.record(played())
    assert len([r for r in caplog.records if r.levelno == logging.WARNING]) == 2


def test_an_error_message_is_never_logged(caplog):
    store, _ = make_store(FakeDynamo(RuntimeError("password=hunter2 arn:aws:dynamodb:table/x")))
    with caplog.at_level(logging.DEBUG, logger="app"):
        store.record(played())
    assert "RuntimeError" in caplog.text
    assert "hunter2" not in caplog.text and "arn:aws" not in caplog.text


def test_unsafe_error_codes_are_not_logged(caplog):
    store, _ = make_store(FakeDynamo(client_error("bad code with spaces and secret=1")))
    with caplog.at_level(logging.WARNING, logger="app"):
        store.record(played())
    assert "secret=1" not in caplog.text and "ClientError" in caplog.text


def test_client_creation_failure_is_swallowed():
    def broken(region):
        raise RuntimeError("no endpoint")

    store = DynamoTelemetryStore(
        "t", "us-east-1", client_factory=broken, credentials_present=lambda: True
    )
    store.record(played())
    assert store.failed == 1


# --- missing credentials and selection ---------------------------------------------


def test_missing_credentials_turn_the_store_off_on_first_use(caplog):
    checks = []
    created = []

    def no_credentials() -> bool:
        checks.append(1)
        return False

    store = DynamoTelemetryStore(
        "t",
        "us-east-1",
        client_factory=lambda region: created.append(region),
        credentials_present=no_credentials,
        max_writes_per_sec=20,
    )
    assert checks == []  # nothing happens at construction
    with caplog.at_level(logging.INFO, logger="app.telemetry"):
        for _ in range(3):
            store.record(played())
    assert store.off and checks == [1] and created == []
    assert store.failed == 0 and store.written == 0
    assert not [r for r in caplog.records if r.levelno >= logging.WARNING]


def test_credentials_present_creates_the_client_once():
    created = []
    fake = FakeDynamo()

    def factory(region):
        created.append(region)
        return fake

    clock = Clock()
    store = DynamoTelemetryStore(
        "t",
        "eu-west-1",
        client_factory=factory,
        credentials_present=lambda: True,
        clock=clock,
        now=lambda: NOW,
    )
    assert created == []  # lazy
    for _ in range(3):
        store.record(played())
        clock.now += 1
    assert created == ["eu-west-1"] and len(fake.calls) == 3


@pytest.mark.parametrize(
    "overrides",
    [
        {"telemetry_enabled": False, "telemetry_table": "t", "aws_region": "us-east-1"},
        {"telemetry_table": "", "aws_region": "us-east-1"},
        {"telemetry_table": "t", "aws_region": ""},
        {},
    ],
)
def test_the_factory_gives_a_null_store_when_unconfigured(overrides):
    assert isinstance(build_telemetry_store(make_settings(**overrides)), NullTelemetryStore)


def test_the_factory_gives_a_dynamo_store_without_touching_aws(monkeypatch):
    import boto3

    def forbidden(*args, **kwargs):
        raise AssertionError("no AWS access at selection time")

    monkeypatch.setattr(boto3, "Session", forbidden)
    monkeypatch.setattr(boto3, "client", forbidden)
    store = build_telemetry_store(
        make_settings(telemetry_table="t", aws_region="us-east-1", telemetry_ttl_days=7)
    )
    assert isinstance(store, DynamoTelemetryStore)


def test_lifespan_selects_the_store(monkeypatch):
    monkeypatch.setattr(main, "settings", make_settings())
    with TestClient(main.app):
        assert isinstance(main.app.state.telemetry, NullTelemetryStore)
    monkeypatch.setattr(
        main, "settings", make_settings(telemetry_table="t", aws_region="us-east-1")
    )
    with TestClient(main.app):
        assert isinstance(main.app.state.telemetry, DynamoTelemetryStore)


def test_null_and_memory_stores():
    assert NullTelemetryStore().record(played()) is None
    memory = MemoryTelemetryStore()
    event = played()
    memory.record(event)
    event["ti"] = "changed"
    assert memory.events == [played()]


# --- the real boto3 client, stubbed --------------------------------------------------


def test_the_real_client_has_the_documented_timeouts(monkeypatch):
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "test")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "test")
    config = _default_client("us-east-1").meta.config
    assert config.connect_timeout == 1 and config.read_timeout == 1
    assert config.retries["mode"] == "standard"
    # `max_attempts: 2` counts retries in botocore, so 3 tries in total.
    assert config.retries["total_max_attempts"] == 3


def test_the_item_passes_boto3_parameter_validation(monkeypatch):
    """A `Stubber` checks the request against the DynamoDB service model."""
    from botocore.stub import Stubber

    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "test")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "test")
    real = _default_client("us-east-1")
    with Stubber(real) as stubber:
        stubber.add_response("put_item", {})
        stubber.add_client_error("put_item", "ProvisionedThroughputExceededException")
        store, _ = make_store(real, max_writes_per_sec=20)
        clock = store._clock
        store.record(big_side_b_event())
        clock.now += 1
        store.record(played())
        stubber.assert_no_pending_responses()
    assert store.written == 1 and store.failed == 1


# --- settings ----------------------------------------------------------------------


def test_telemetry_settings_defaults():
    s = make_settings()
    assert s.telemetry_enabled is True
    assert s.telemetry_table == ""
    assert s.aws_region == ""
    assert s.telemetry_max_writes_per_sec == 4
    assert s.telemetry_ttl_days == 180


@pytest.mark.parametrize(
    "name,good,bad",
    [
        ("telemetry_max_writes_per_sec", (1, 20), (0, 21)),
        ("telemetry_ttl_days", (1, 3650), (0, 3651)),
    ],
)
def test_telemetry_settings_bounds(name, good, bad):
    for value in good:
        assert getattr(make_settings(**{name: value}), name) == value
    for value in bad:
        with pytest.raises(ValidationError):
            make_settings(**{name: value})


def test_telemetry_settings_come_from_the_environment(monkeypatch):
    monkeypatch.setenv("TELEMETRY_ENABLED", "false")
    monkeypatch.setenv("TELEMETRY_TABLE", " cassette ")
    monkeypatch.setenv("AWS_REGION", "us-east-2")
    monkeypatch.setenv("TELEMETRY_MAX_WRITES_PER_SEC", "2")
    monkeypatch.setenv("TELEMETRY_TTL_DAYS", "30")
    s = make_settings()
    assert (s.telemetry_enabled, s.telemetry_table, s.aws_region) == (False, "cassette", "us-east-2")
    assert (s.telemetry_max_writes_per_sec, s.telemetry_ttl_days) == (2, 30)


def test_settings_never_hold_aws_credentials(monkeypatch):
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "AKIAEXAMPLE")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "secret-value")
    s = make_settings()
    assert "AKIAEXAMPLE" not in repr(s) and "secret-value" not in repr(s)
    assert not any("key" in name and "aws" in name for name in type(s).model_fields)


def test_env_example_and_blueprint_list_the_telemetry_settings():
    root = Path(__file__).parent.parent
    text = (root / ".env.example").read_text()
    for name in (
        "TELEMETRY_ENABLED",
        "TELEMETRY_TABLE",
        "AWS_REGION",
        "TELEMETRY_MAX_WRITES_PER_SEC",
        "TELEMETRY_TTL_DAYS",
    ):
        assert f"\n{name}=\n" in text
    assert "AWS_ACCESS_KEY_ID=" not in text.replace("(AWS_ACCESS_KEY_ID", "")
    blueprint = (root.parent / "render.yaml").read_text()
    for name in ("TELEMETRY_ENABLED", "TELEMETRY_TABLE", "AWS_REGION"):
        assert f"key: {name}" in blueprint
