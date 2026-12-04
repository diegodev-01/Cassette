from pathlib import Path

import pytest
from pydantic import SecretStr, ValidationError

from app.config import Settings


def make(**kwargs) -> Settings:
    # Ignore any local .env so tests are deterministic.
    return Settings(_env_file=None, **kwargs)


def test_defaults():
    s = make()
    assert s.source_timeout_sec == 1.75
    assert s.spotify_client_id is None
    assert s.dataset_s3_bucket is None
    assert s.dataset_path is None


@pytest.mark.parametrize("value", [1.5, 1.75, 2.0])
def test_timeout_within_range_accepted(value):
    assert make(source_timeout_sec=value).source_timeout_sec == value


@pytest.mark.parametrize("value", [0.5, 1.49, 2.01, 5])
def test_timeout_outside_range_rejected(value):
    with pytest.raises(ValidationError):
        make(source_timeout_sec=value)


def test_timeout_from_env_outside_range_rejected(monkeypatch):
    monkeypatch.setenv("SOURCE_TIMEOUT_SEC", "3")
    with pytest.raises(ValidationError):
        make()


def test_secrets_are_secretstr_and_masked(monkeypatch):
    monkeypatch.setenv("SPOTIFY_CLIENT_SECRET", "s3cret")
    s = make()
    assert isinstance(s.spotify_client_secret, SecretStr)
    assert "s3cret" not in repr(s)
    assert s.spotify_client_secret.get_secret_value() == "s3cret"


def test_dataset_path_from_env(monkeypatch):
    monkeypatch.setenv("DATASET_PATH", "/data/audio_features.csv")
    assert make().dataset_path == Path("/data/audio_features.csv")


def test_empty_dataset_path_env_means_unset(monkeypatch):
    monkeypatch.setenv("DATASET_PATH", "")
    assert make().dataset_path is None


def test_side_b_resolve_deadline_default():
    assert make().side_b_resolve_deadline_sec == 8.0


@pytest.mark.parametrize("value", [2, 8, 15])
def test_side_b_resolve_deadline_within_range_accepted(value):
    assert make(side_b_resolve_deadline_sec=value).side_b_resolve_deadline_sec == value


@pytest.mark.parametrize("value", [0.5, 1.99, 15.01, 60])
def test_side_b_resolve_deadline_outside_range_rejected(value):
    with pytest.raises(ValidationError):
        make(side_b_resolve_deadline_sec=value)


def test_tracks_resolve_deadline_default():
    assert make().tracks_resolve_deadline_sec == 8.0


@pytest.mark.parametrize("value", [2.0, 8.0, 15.0])
def test_tracks_resolve_deadline_within_range_accepted(value):
    assert make(tracks_resolve_deadline_sec=value).tracks_resolve_deadline_sec == value


@pytest.mark.parametrize("value", [0, 1.99, 15.01, 60])
def test_tracks_resolve_deadline_outside_range_rejected(value):
    with pytest.raises(ValidationError):
        make(tracks_resolve_deadline_sec=value)


def test_tracks_resolve_deadline_from_env(monkeypatch):
    monkeypatch.setenv("TRACKS_RESOLVE_DEADLINE_SEC", "5")
    assert make().tracks_resolve_deadline_sec == 5.0


def test_log_level_default():
    assert make().log_level == "INFO"


@pytest.mark.parametrize("value", ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"])
def test_log_level_standard_names_accepted(value):
    assert make(log_level=value).log_level == value


def test_log_level_from_env_is_case_insensitive(monkeypatch):
    monkeypatch.setenv("LOG_LEVEL", " debug ")
    assert make().log_level == "DEBUG"


def test_empty_log_level_env_means_default(monkeypatch):
    monkeypatch.setenv("LOG_LEVEL", "")
    assert make().log_level == "INFO"


@pytest.mark.parametrize("value", ["VERBOSE", "TRACE", "NOTSET", "10", "0"])
def test_log_level_invalid_rejected(value):
    with pytest.raises(ValidationError):
        make(log_level=value)


def test_log_level_from_env_invalid_rejected(monkeypatch):
    monkeypatch.setenv("LOG_LEVEL", "LOUD")
    with pytest.raises(ValidationError):
        make()


# --- live Side B settings --------------------------------------------------------------


def test_live_defaults():
    s = make()
    assert s.side_b_live_enabled is True
    assert s.side_b_live_artist_sample == 3
    assert s.side_b_live_request_cap == 20
    assert s.side_b_live_min_fill == 0.85
    assert s.side_b_live_cache_ttl_sec == 600
    assert s.side_b_live_cache_max_entries == 512


@pytest.mark.parametrize(
    "name,good,bad",
    [
        ("side_b_live_artist_sample", (1, 5), (0, 6)),
        ("side_b_live_request_cap", (8, 40), (7, 41)),
        ("side_b_live_min_fill", (0.5, 1.0), (0.49, 1.01)),
        ("side_b_live_cache_ttl_sec", (60, 900), (59, 901)),
    ],
)
def test_live_bounds(name, good, bad):
    for value in good:
        assert getattr(make(**{name: value}), name) == value
    for value in bad:
        with pytest.raises(ValidationError):
            make(**{name: value})


def test_live_settings_come_from_the_environment(monkeypatch):
    monkeypatch.setenv("SIDE_B_LIVE_ENABLED", "false")
    monkeypatch.setenv("SIDE_B_LIVE_ARTIST_SAMPLE", "2")
    monkeypatch.setenv("SIDE_B_LIVE_REQUEST_CAP", "10")
    monkeypatch.setenv("SIDE_B_LIVE_MIN_FILL", "0.7")
    s = make()
    assert (s.side_b_live_enabled, s.side_b_live_artist_sample) == (False, 2)
    assert (s.side_b_live_request_cap, s.side_b_live_min_fill) == (10, 0.7)


def test_the_discovery_settings_are_gone():
    s = make()
    for name in (
        "side_b_discovery_enabled",
        "side_b_discovery_max_share",
        "side_b_discovery_artist_sample",
    ):
        assert not hasattr(s, name)


def test_env_example_lists_the_live_settings_and_not_the_old_ones():
    text = (Path(__file__).parent.parent / ".env.example").read_text()
    for name in (
        "SIDE_B_LIVE_ENABLED",
        "SIDE_B_LIVE_ARTIST_SAMPLE",
        "SIDE_B_LIVE_REQUEST_CAP",
        "SIDE_B_LIVE_MIN_FILL",
        "SIDE_B_LIVE_CACHE_TTL_SEC",
        "SIDE_B_LIVE_CACHE_MAX_ENTRIES",
    ):
        assert f"\n{name}=\n" in text
    assert "DISCOVERY" not in text
