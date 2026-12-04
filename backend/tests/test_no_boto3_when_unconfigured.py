"""boto3 is never touched unless telemetry is on and a table and a region are set.

Without those, a deployment outside AWS (Render, a laptop) must not create a
boto3 session or client, because boto3 could then probe the EC2 instance
metadata endpoint for credentials. Two layers check it:

* In process, `boto3.client`, `boto3.Session` and `boto3.session.Session` raise
  while the lifespan runs and the Side B, replace and telemetry endpoints are
  called.
* In a fresh interpreter, `boto3` and `botocore` are not even imported. The test
  process itself cannot show that, since other tests import botocore.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from helpers import make_settings
from test_recommend_side_b import playable
from test_replace_side_b import b_track

from app import main
from app.config import get_settings
from app.models.track import Source
from app.telemetry import NullTelemetryStore

BACKEND = Path(__file__).parent.parent

# Each case leaves telemetry unconfigured in a different way (as settings).
UNCONFIGURED = {
    "disabled": {"telemetry_enabled": False, "telemetry_table": "t", "aws_region": "us-east-1"},
    "no_table": {"telemetry_table": "", "aws_region": "us-east-1"},
    "no_region": {"telemetry_table": "t", "aws_region": ""},
}
# The same cases as environment variables, for the fresh interpreter.
UNCONFIGURED_ENV = {
    "disabled": {"TELEMETRY_ENABLED": "false", "TELEMETRY_TABLE": "t", "AWS_REGION": "us-east-1"},
    "no_table": {"TELEMETRY_TABLE": "", "AWS_REGION": "us-east-1"},
    "no_region": {"TELEMETRY_TABLE": "t", "AWS_REGION": ""},
}


def bodies() -> dict[str, dict]:
    side_a = [playable(Source.DEEZER, "sa1", "Slipknot", "Psychosocial").model_dump(mode="json")]
    current = [b_track(i).model_dump(mode="json") for i in range(6)]
    return {
        "side_b": {"side_a_tracks": side_a, "intent": "SAME_VIBE", "max_side_sec": 1800},
        "replace": {
            "side_a_tracks": side_a,
            "intent": "SAME_VIBE",
            "max_side_sec": 1800,
            "side_b_tracks": current,
            "replace_index": 2,
        },
        "telemetry": {"event": "track_played", "track_id": "dz_1", "side": "B", "preview": True},
    }


def forbidden(*args, **kwargs):
    raise AssertionError("boto3 was used although telemetry is not configured")


@pytest.fixture
def boto3_forbidden(monkeypatch):
    import boto3
    import boto3.session

    monkeypatch.setattr(boto3, "client", forbidden)
    monkeypatch.setattr(boto3, "Session", forbidden)
    monkeypatch.setattr(boto3.session, "Session", forbidden)
    monkeypatch.setattr(boto3, "resource", forbidden)


@pytest.mark.parametrize("case", UNCONFIGURED)
def test_the_store_is_null_and_boto3_is_never_touched(case, boto3_forbidden, monkeypatch):
    """Lifespan, `/recommend-side-b`, replace and `/telemetry`, with boto3 booby-trapped."""
    for name in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_PROFILE"):
        monkeypatch.delenv(name, raising=False)
    # Live is off, so the requests make no network call at all.
    settings = make_settings(side_b_live_enabled=False, **UNCONFIGURED[case])
    monkeypatch.setattr(main, "settings", settings)
    main.app.dependency_overrides[get_settings] = lambda: settings
    try:
        with TestClient(main.app) as client:
            assert isinstance(main.app.state.telemetry, NullTelemetryStore)
            payloads = bodies()
            assert client.post("/recommend-side-b", json=payloads["side_b"]).status_code == 200
            assert (
                client.post("/recommend-side-b/replace", json=payloads["replace"]).status_code
                == 200
            )
            accepted = client.post("/telemetry", json=payloads["telemetry"])
            assert accepted.status_code == 202, accepted.text
    finally:
        main.app.dependency_overrides.clear()


def test_the_trap_would_catch_a_boto3_call(boto3_forbidden):
    import boto3

    for call in (boto3.client, boto3.Session):
        with pytest.raises(AssertionError, match="boto3 was used"):
            call("dynamodb")


SCRIPT = """
import json, sys
from fastapi.testclient import TestClient
from app.main import app

before = {"boto3": "boto3" in sys.modules, "botocore": "botocore" in sys.modules}
payloads = json.loads(sys.stdin.read())
with TestClient(app) as client:
    store = type(app.state.telemetry).__name__
    statuses = [
        client.post("/recommend-side-b", json=payloads["side_b"]).status_code,
        client.post("/recommend-side-b/replace", json=payloads["replace"]).status_code,
        client.post("/telemetry", json=payloads["telemetry"]).status_code,
    ]
after = {"boto3": "boto3" in sys.modules, "botocore": "botocore" in sys.modules}
print(json.dumps({"before": before, "after": after, "store": store, "statuses": statuses}))
"""


@pytest.mark.parametrize("case", UNCONFIGURED_ENV)
def test_boto3_is_not_even_imported_in_a_fresh_interpreter(case, tmp_path):
    env = {
        "PATH": os.environ.get("PATH", ""),
        "PYTHONPATH": str(BACKEND),
        "SIDE_B_LIVE_ENABLED": "false",
        **UNCONFIGURED_ENV[case],
    }
    payloads = bodies()
    # `cwd` is empty, so no `.env` file is read.
    done = subprocess.run(
        [sys.executable, "-c", SCRIPT],
        input=json.dumps(payloads),
        capture_output=True,
        text=True,
        cwd=tmp_path,
        env=env,
        timeout=120,
    )
    assert done.returncode == 0, done.stderr
    report = json.loads(done.stdout.strip().splitlines()[-1])
    assert report["store"] == "NullTelemetryStore"
    assert report["statuses"] == [200, 200, 202]
    assert report["before"] == {"boto3": False, "botocore": False}
    assert report["after"] == {"boto3": False, "botocore": False}


def test_no_module_imports_boto3_at_the_top_level():
    """boto3 and botocore are imported inside functions of `app.telemetry.dynamo` only."""
    import ast

    offenders = []
    for path in (BACKEND / "app").rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in tree.body:
            names = []
            if isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module:
                names = [node.module]
            if any(name.split(".")[0] in {"boto3", "botocore"} for name in names):
                offenders.append(str(path.relative_to(BACKEND)))
    assert offenders == []
