from pathlib import Path

import yaml

BLUEPRINT = Path(__file__).parent.parent.parent / "render.yaml"

# Variables whose value is entered in the dashboard: the file must hold none.
SECRET_KEYS = {
    "ALLOWED_ORIGINS",
    "TELEMETRY_TABLE",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "SOUNDCLOUD_CLIENT_ID",
    "JAMENDO_CLIENT_ID",
}


def _service() -> dict:
    [service] = yaml.safe_load(BLUEPRINT.read_text())["services"]
    return service


def _env() -> dict[str, dict]:
    items = _service()["envVars"]
    env = {item["key"]: item for item in items}
    assert len(env) == len(items), "duplicate env var keys"
    return env


def test_the_service_is_a_free_python_web_service_in_backend():
    service = _service()
    assert service["type"] == "web"
    assert service["runtime"] == "python"
    assert service["plan"] == "free"
    assert service["rootDir"] == "backend"
    assert service["healthCheckPath"] == "/health"
    assert service["autoDeploy"] is False


def test_the_commands_use_pyproject_and_hide_access_logs():
    service = _service()
    assert service["buildCommand"] == "pip install --upgrade pip && pip install ."
    start = service["startCommand"]
    assert start.startswith("uvicorn app.main:app ")
    assert "--port ${PORT:-8000}" in start
    assert "--no-access-log" in start


def test_secret_env_vars_hold_no_value():
    env = _env()
    for key in SECRET_KEYS:
        assert env[key] == {"key": key, "sync": False}


def test_the_python_version_proxy_hops_and_dataset_path():
    env = _env()
    assert env["PYTHON_VERSION"]["value"].startswith("3.11.")
    assert env["TRUSTED_PROXY_HOPS"]["value"] == "1"
    assert env["DATASET_PATH"]["value"] == "/etc/secrets/dataset.csv"


def test_boto3_never_probes_the_ec2_metadata_endpoint():
    # Defence in depth: the app creates no boto3 session unless telemetry is
    # configured, and outside AWS the metadata probe is switched off as well.
    assert _env()["AWS_EC2_METADATA_DISABLED"] == {
        "key": "AWS_EC2_METADATA_DISABLED",
        "value": "true",
    }
