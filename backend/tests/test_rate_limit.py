import logging
import re

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from helpers import make_settings
from pydantic import ValidationError

from app import main
from app.main import app
from app.net.rate_limit import DEFAULT_LIMITS, GROUPS, RateLimiter, rate_limit
from app.routers.search import get_adapters, get_feature_index, get_http_client


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def small_app(limiter: RateLimiter | None) -> TestClient:
    """An app with one route per group, so the limiter is tested alone."""
    api = FastAPI()
    for group in GROUPS:
        api.add_api_route(
            f"/{group}", lambda: {"ok": True}, dependencies=[Depends(rate_limit(group))]
        )
    api.add_api_route("/free", lambda: {"ok": True})
    if limiter is not None:
        api.state.rate_limiter = limiter
    return TestClient(api)


def xff(ip: str) -> dict[str, str]:
    return {"X-Forwarded-For": ip}


# --- the limiter ---------------------------------------------------------------------


def test_under_the_limit_is_allowed_and_counts_down():
    limiter = RateLimiter({"search": 3}, clock=Clock())
    decisions = [limiter.check("search", "1.1.1.1") for _ in range(3)]
    assert all(d.allowed for d in decisions)
    assert [d.remaining for d in decisions] == [2, 1, 0]
    assert {d.limit for d in decisions} == {3}


def test_over_the_limit_is_refused_with_whole_second_retry_after():
    limiter = RateLimiter({"search": 60}, clock=Clock())  # 1 token per second
    for _ in range(60):
        assert limiter.check("search", "1.1.1.1").allowed
    refused = limiter.check("search", "1.1.1.1")
    assert not refused.allowed
    assert refused.remaining == 0
    assert refused.retry_after == 1


def test_retry_after_is_the_time_until_a_token_is_back():
    limiter = RateLimiter({"side_b": 10}, clock=(clock := Clock()))  # 1 token per 6 s
    for _ in range(10):
        limiter.check("side_b", "1.1.1.1")
    assert limiter.check("side_b", "1.1.1.1").retry_after == 6
    clock.advance(2)
    assert limiter.check("side_b", "1.1.1.1").retry_after == 4
    clock.advance(0.5)
    assert limiter.check("side_b", "1.1.1.1").retry_after == 4  # 3.5 s, rounded up


def test_the_window_resets_with_the_clock():
    limiter = RateLimiter({"side_b": 10}, clock=(clock := Clock()))
    for _ in range(10):
        limiter.check("side_b", "1.1.1.1")
    refused = limiter.check("side_b", "1.1.1.1")
    assert not refused.allowed
    clock.advance(refused.retry_after)
    assert limiter.check("side_b", "1.1.1.1").allowed
    assert not limiter.check("side_b", "1.1.1.1").allowed  # only one token came back
    clock.advance(60)
    assert [limiter.check("side_b", "1.1.1.1").allowed for _ in range(10)] == [True] * 10


def test_clients_are_independent():
    limiter = RateLimiter({"search": 1}, clock=Clock())
    assert limiter.check("search", "1.1.1.1").allowed
    assert not limiter.check("search", "1.1.1.1").allowed
    assert limiter.check("search", "2.2.2.2").allowed


def test_groups_are_independent():
    limiter = RateLimiter({"search": 1, "resolve": 1}, clock=Clock())
    assert limiter.check("search", "1.1.1.1").allowed
    assert not limiter.check("search", "1.1.1.1").allowed
    assert limiter.check("resolve", "1.1.1.1").allowed


def test_missing_groups_get_the_defaults():
    assert RateLimiter({"search": 5}).limits == {**DEFAULT_LIMITS, "search": 5}


def test_bad_limiter_arguments_are_rejected():
    with pytest.raises(ValueError):
        RateLimiter({"nope": 5})
    with pytest.raises(ValueError):
        RateLimiter({"search": 0})
    with pytest.raises(ValueError):
        RateLimiter(max_keys=0)
    with pytest.raises(ValueError):
        rate_limit("nope")


def test_disabled_limiter_never_refuses():
    limiter = RateLimiter({"search": 1}, enabled=False, clock=Clock())
    assert all(limiter.check("search", "1.1.1.1").allowed for _ in range(50))
    assert len(limiter) == 0


def test_the_number_of_keys_is_bounded_and_least_recently_used_goes_first():
    limiter = RateLimiter({"search": 2}, clock=Clock(), max_keys=3)
    limiter.check("search", "10.0.0.1")
    limiter.check("search", "10.0.0.1")  # .1 is now empty
    limiter.check("search", "10.0.0.2")
    limiter.check("search", "10.0.0.3")
    assert len(limiter) == 3
    limiter.check("search", "10.0.0.4")  # evicts .1, the least recently used
    assert len(limiter) == 3
    assert limiter.check("search", "10.0.0.1").remaining == 1  # started over
    for i in range(100):
        limiter.check("search", f"10.1.0.{i}")
    assert len(limiter) == 3


def test_the_default_bound_is_about_ten_thousand_keys():
    limiter = RateLimiter(clock=Clock())
    for i in range(10_050):
        limiter.check("search", f"10.{i // 65536}.{(i // 256) % 256}.{i % 256}")
    assert len(limiter) == 10_000


def test_keys_hold_no_raw_ip():
    limiter = RateLimiter(clock=Clock())
    limiter.check("search", "203.0.113.77")
    [(group, digest)] = limiter._buckets
    assert group == "search"
    assert len(digest) == 32
    assert b"203.0.113.77" not in digest
    assert "203.0.113.77" not in repr(limiter._buckets)


def test_the_digest_depends_on_the_process_secret():
    a = RateLimiter(secret=b"a" * 32)._key("search", "1.1.1.1")
    b = RateLimiter(secret=b"b" * 32)._key("search", "1.1.1.1")
    assert a != b
    assert RateLimiter()._key("search", "1.1.1.1") != RateLimiter()._key("search", "1.1.1.1")


# --- logging -------------------------------------------------------------------------


def test_one_aggregate_info_line_per_group_per_minute(caplog):
    limiter = RateLimiter({"search": 1, "resolve": 1}, clock=(clock := Clock()))
    with caplog.at_level(logging.INFO, logger="app.net.rate_limit"):
        for ip in ("1.1.1.1", "2.2.2.2"):
            limiter.check("search", ip)
        for _ in range(5):
            limiter.check("search", "1.1.1.1")
            limiter.check("search", "2.2.2.2")
        limiter.check("resolve", "1.1.1.1")
        limiter.check("resolve", "1.1.1.1")
        first = [r.getMessage() for r in caplog.records]
        clock.advance(61)
        limiter.check("search", "3.3.3.3")
        limiter.check("search", "3.3.3.3")
        second = [r.getMessage() for r in caplog.records][len(first):]
    assert first == [
        "rate limit: group=search limited=1",
        "rate limit: group=resolve limited=1",
    ]
    # 9 refusals were counted after the first line and are written by the next.
    assert second == ["rate limit: group=search limited=10"]


def test_logs_hold_no_ip_or_hash(caplog):
    limiter = RateLimiter({"search": 1}, trusted_hops=1, clock=Clock(), secret=b"k" * 32)
    digest = limiter._key("search", "203.0.113.77")[1]
    with caplog.at_level(logging.DEBUG, logger="app"):
        client = small_app(limiter)
        for _ in range(3):
            client.get("/search", headers=xff("198.51.100.1, 203.0.113.77"))
    assert caplog.records
    text = caplog.text
    assert "203.0.113.77" not in text
    assert "198.51.100.1" not in text
    assert digest.hex() not in text and repr(digest) not in text


# --- the dependency ------------------------------------------------------------------


def test_requests_under_the_limit_get_200_with_headers():
    client = small_app(RateLimiter({"search": 3}, trusted_hops=1, clock=Clock()))
    response = client.get("/search", headers=xff("1.1.1.1"))
    assert response.status_code == 200
    assert response.headers["x-ratelimit-limit"] == "3"
    assert response.headers["x-ratelimit-remaining"] == "2"
    assert "retry-after" not in response.headers


def test_over_the_limit_gets_429_and_the_window_resets():
    clock = Clock()
    client = small_app(RateLimiter({"side_b": 10}, trusted_hops=1, clock=clock))
    for _ in range(10):
        assert client.get("/side_b", headers=xff("1.1.1.1")).status_code == 200
    response = client.get("/side_b", headers=xff("1.1.1.1"))
    assert response.status_code == 429
    assert response.json() == {"detail": "Too many requests"}
    assert re.fullmatch(r"[1-9]\d*", response.headers["retry-after"])
    assert response.headers["retry-after"] == "6"
    assert response.headers["x-ratelimit-limit"] == "10"
    assert response.headers["x-ratelimit-remaining"] == "0"
    clock.advance(int(response.headers["retry-after"]))
    assert client.get("/side_b", headers=xff("1.1.1.1")).status_code == 200


def test_routes_in_different_groups_do_not_share_a_budget():
    client = small_app(RateLimiter({"search": 1, "resolve": 1}, trusted_hops=1, clock=Clock()))
    assert client.get("/search", headers=xff("1.1.1.1")).status_code == 200
    assert client.get("/search", headers=xff("1.1.1.1")).status_code == 429
    assert client.get("/resolve", headers=xff("1.1.1.1")).status_code == 200


def test_a_spoofed_leftmost_xff_entry_does_not_dodge_the_limit():
    client = small_app(RateLimiter({"search": 2}, trusted_hops=1, clock=Clock()))
    statuses = [
        client.get("/search", headers=xff(f"9.9.9.{i}, 198.51.100.4")).status_code
        for i in range(4)
    ]
    assert statuses == [200, 200, 429, 429]


def test_zero_hops_ignores_the_header():
    client = small_app(RateLimiter({"search": 2}, trusted_hops=0, clock=Clock()))
    statuses = [client.get("/search", headers=xff(f"9.9.9.{i}")).status_code for i in range(3)]
    assert statuses == [200, 200, 429]


def test_one_hop_separates_clients_by_the_last_entry():
    client = small_app(RateLimiter({"search": 1}, trusted_hops=1, clock=Clock()))
    assert client.get("/search", headers=xff("1.1.1.1")).status_code == 200
    assert client.get("/search", headers=xff("2.2.2.2")).status_code == 200
    assert client.get("/search", headers=xff("1.1.1.1")).status_code == 429


def test_malformed_headers_fall_back_to_the_socket_address():
    client = small_app(RateLimiter({"search": 2}, trusted_hops=1, clock=Clock()))
    statuses = [
        client.get("/search", headers=xff(value)).status_code
        for value in ("not-an-ip", "", "garbage, junk")
    ]
    assert statuses == [200, 200, 429]


def test_ipv6_clients_in_one_64_share_a_budget():
    client = small_app(RateLimiter({"search": 1}, trusted_hops=1, clock=Clock()))
    assert client.get("/search", headers=xff("2001:db8:1:2::1")).status_code == 200
    assert client.get("/search", headers=xff("2001:db8:1:2:ffff::9")).status_code == 429
    assert client.get("/search", headers=xff("2001:db8:1:3::1")).status_code == 200


def test_without_a_limiter_the_dependency_does_nothing():
    client = small_app(None)
    assert all(client.get("/search").status_code == 200 for _ in range(100))
    assert "x-ratelimit-limit" not in client.get("/search").headers


def test_a_disabled_limiter_does_nothing():
    client = small_app(RateLimiter({"search": 1}, enabled=False, clock=Clock()))
    responses = [client.get("/search") for _ in range(20)]
    assert {r.status_code for r in responses} == {200}
    assert "x-ratelimit-limit" not in responses[0].headers


# --- the real app --------------------------------------------------------------------


@pytest.fixture
def real_app_client():
    app.dependency_overrides[get_http_client] = lambda: None
    app.dependency_overrides[get_adapters] = lambda: []
    app.dependency_overrides[get_feature_index] = lambda: None
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.mark.parametrize(
    "method,path,group",
    [
        ("GET", "/search?q=x", "search"),
        ("POST", "/tracks/resolve", "resolve"),
        ("POST", "/recommend-side-b", "side_b"),
        ("POST", "/recommend-side-b/replace", "replace"),
    ],
)
def test_each_real_route_uses_its_own_group(real_app_client, method, path, group):
    # Only `group` has a budget of 1. Invalid bodies give 422, which is enough:
    # the limit is checked before the body.
    limits = {name: 1000 for name in GROUPS} | {group: 1}
    app.state.rate_limiter = RateLimiter(limits, clock=Clock())
    first = real_app_client.request(method, path, json={} if method == "POST" else None)
    second = real_app_client.request(method, path, json={} if method == "POST" else None)
    assert first.status_code != 429
    assert second.status_code == 429


def test_search_is_limited_on_the_real_app(real_app_client):
    app.state.rate_limiter = RateLimiter({"search": 2}, clock=Clock())
    statuses = [real_app_client.get("/search", params={"q": "x"}).status_code for _ in range(3)]
    assert statuses == [200, 200, 429]


def test_the_limit_runs_before_body_validation(real_app_client):
    app.state.rate_limiter = RateLimiter({"side_b": 1, "replace": 1, "resolve": 1}, clock=Clock())
    for path in ("/recommend-side-b", "/recommend-side-b/replace", "/tracks/resolve"):
        assert real_app_client.post(path, json={}).status_code == 422
        assert real_app_client.post(path, json={}).status_code == 429


def test_health_is_never_limited_even_with_a_tiny_budget(real_app_client):
    app.state.rate_limiter = RateLimiter({group: 1 for group in GROUPS}, clock=Clock())
    assert {real_app_client.get("/health").status_code for _ in range(300)} == {200}
    assert real_app_client.head("/health").status_code == 200


def test_cors_exposes_the_rate_limit_headers(real_app_client):
    app.state.rate_limiter = RateLimiter({"search": 1}, clock=Clock())
    origin = "http://localhost:5173"
    real_app_client.get("/search", params={"q": "x"}, headers={"Origin": origin})
    response = real_app_client.get("/search", params={"q": "x"}, headers={"Origin": origin})
    assert response.status_code == 429
    assert response.headers["access-control-allow-origin"] == origin
    exposed = response.headers["access-control-expose-headers"]
    assert "Retry-After" in exposed and "X-RateLimit-Remaining" in exposed


# --- lifespan and settings -----------------------------------------------------------


def test_lifespan_creates_the_limiter_from_settings(monkeypatch):
    monkeypatch.setattr(
        main,
        "settings",
        make_settings(trusted_proxy_hops=1, rate_limit_search_per_min=7, rate_limit_enabled=False),
    )
    with TestClient(app):
        limiter = app.state.rate_limiter
        assert limiter.limits["search"] == 7
        assert limiter.trusted_hops == 1
        assert limiter.enabled is False


def test_settings_defaults():
    s = make_settings()
    assert s.trusted_proxy_hops == 0
    assert s.rate_limit_enabled is True
    assert s.rate_limits == DEFAULT_LIMITS


@pytest.mark.parametrize(
    "name,good,bad",
    [
        ("trusted_proxy_hops", (0, 3), (-1, 4)),
        ("rate_limit_search_per_min", (1, 1000), (0, 1001)),
        ("rate_limit_resolve_per_min", (1, 1000), (0, 1001)),
        ("rate_limit_side_b_per_min", (1, 1000), (0, 1001)),
        ("rate_limit_replace_per_min", (1, 1000), (0, 1001)),
        ("rate_limit_telemetry_per_min", (1, 1000), (0, 1001)),
    ],
)
def test_settings_bounds(name, good, bad):
    for value in good:
        assert getattr(make_settings(**{name: value}), name) == value
    for value in bad:
        with pytest.raises(ValidationError):
            make_settings(**{name: value})


def test_settings_come_from_the_environment(monkeypatch):
    monkeypatch.setenv("TRUSTED_PROXY_HOPS", "1")
    monkeypatch.setenv("RATE_LIMIT_ENABLED", "false")
    monkeypatch.setenv("RATE_LIMIT_SIDE_B_PER_MIN", "5")
    s = make_settings()
    assert (s.trusted_proxy_hops, s.rate_limit_enabled, s.rate_limits["side_b"]) == (1, False, 5)


def test_default_limits_match_the_settings_defaults():
    assert DEFAULT_LIMITS == make_settings().rate_limits


def test_env_example_lists_the_rate_limit_settings():
    from pathlib import Path

    text = (Path(__file__).parent.parent / ".env.example").read_text()
    for name in (
        "TRUSTED_PROXY_HOPS",
        "RATE_LIMIT_ENABLED",
        "RATE_LIMIT_SEARCH_PER_MIN",
        "RATE_LIMIT_RESOLVE_PER_MIN",
        "RATE_LIMIT_SIDE_B_PER_MIN",
        "RATE_LIMIT_REPLACE_PER_MIN",
        "RATE_LIMIT_TELEMETRY_PER_MIN",
    ):
        assert f"\n{name}=\n" in text
