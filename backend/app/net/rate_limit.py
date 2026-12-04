"""In-memory, per-process rate limiting by client IP.

Algorithm: a token bucket per (route group, client). The bucket holds up to
`limit` tokens (the allowed burst), refills at `limit / 60` tokens per second,
and each request takes one. So a client can make `limit` requests at once and
then `limit` per minute on average. When the bucket is empty the request is
refused, and `Retry-After` is the time until one token is back, rounded up to
whole seconds (at least 1). A token bucket needs two numbers per client where a
sliding-window log needs one timestamp per request, which keeps memory flat.

Privacy: the key is `HMAC-SHA256(process-random key, ip)` plus the group. The
random key is made at startup and never stored or logged, so the digests mean
nothing after a restart and cannot be reversed to an address by brute force
without it. No raw IP is kept or logged.

Memory: at most `max_keys` buckets (default 10 000, about 1-2 MB) live at once,
least recently used first out. An evicted client starts over with a full
bucket, so a flood from thousands of addresses can reset other clients' counts.
That is the price of a hard memory cap.

Counters are per process. The free Render plan runs one instance. With several,
each would allow the full limit.

The limiter is created in the app lifespan and kept on `app.state.rate_limiter`.
Without it (tests that skip the lifespan) the `rate_limit` dependency does
nothing.
"""

import hashlib
import hmac
import logging
import math
import secrets
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Mapping
from dataclasses import dataclass

from fastapi import HTTPException, Request, Response

from app.net.client_ip import client_ip

logger = logging.getLogger(__name__)

# Route groups, each with its own limit.
GROUPS = ("search", "resolve", "side_b", "replace", "telemetry")

# Requests per minute, the same defaults as the `RATE_LIMIT_*_PER_MIN` settings.
DEFAULT_LIMITS: dict[str, int] = {
    "search": 60,
    "resolve": 30,
    "side_b": 10,
    "replace": 30,
    "telemetry": 120,
}

DEFAULT_MAX_KEYS = 10_000
# At most one INFO line per group in this many seconds.
LOG_INTERVAL_SEC = 60.0

TOO_MANY_REQUESTS = "Too many requests"


@dataclass(frozen=True)
class Decision:
    """The outcome of one check. `retry_after` is whole seconds, 0 when allowed."""

    allowed: bool
    limit: int
    remaining: int
    retry_after: int = 0


class RateLimiter:
    def __init__(
        self,
        limits: Mapping[str, int] = DEFAULT_LIMITS,
        *,
        enabled: bool = True,
        trusted_hops: int = 0,
        clock: Callable[[], float] = time.monotonic,
        max_keys: int = DEFAULT_MAX_KEYS,
        secret: bytes | None = None,
    ) -> None:
        unknown = set(limits) - set(GROUPS)
        if unknown:
            raise ValueError(f"unknown rate limit groups: {sorted(unknown)}")
        if any(value < 1 for value in limits.values()):
            raise ValueError("every limit must be at least 1 request per minute")
        if max_keys < 1:
            raise ValueError("max_keys must be at least 1")
        # Groups missing from `limits` keep their default.
        self.limits = {**DEFAULT_LIMITS, **limits}
        self.enabled = enabled
        self.trusted_hops = trusted_hops
        self._clock = clock
        self._max_keys = max_keys
        self._secret = secret if secret is not None else secrets.token_bytes(32)
        # (group, digest) -> [tokens, time of the last update], oldest first.
        self._buckets: OrderedDict[tuple[str, bytes], list[float]] = OrderedDict()
        self._lock = threading.Lock()
        # Per group: 429s since the last log line, and when that line was written.
        self._limited: dict[str, int] = {}
        self._last_logged: dict[str, float] = {}

    def __len__(self) -> int:
        return len(self._buckets)

    def _key(self, group: str, ip: str) -> tuple[str, bytes]:
        digest = hmac.new(self._secret, ip.encode(), hashlib.sha256).digest()
        return group, digest

    def check(self, group: str, ip: str) -> Decision:
        """Take one token for `ip` in `group`, or refuse."""
        limit = self.limits[group]
        if not self.enabled:
            return Decision(True, limit, limit)
        key = self._key(group, ip)
        rate = limit / 60.0
        now = self._clock()
        with self._lock:
            bucket = self._buckets.get(key)
            if bucket is None:
                tokens = float(limit)
            else:
                tokens = min(float(limit), bucket[0] + max(0.0, now - bucket[1]) * rate)
            allowed = tokens >= 1.0
            if allowed:
                tokens -= 1.0
            self._buckets[key] = [tokens, now]
            self._buckets.move_to_end(key)
            while len(self._buckets) > self._max_keys:
                self._buckets.popitem(last=False)
            if allowed:
                return Decision(True, limit, int(tokens))
            self._note_limited(group, now)
        # The epsilon keeps float noise from adding a second.
        retry_after = max(1, math.ceil((1.0 - tokens) / rate - 1e-9))
        return Decision(False, limit, 0, retry_after)

    def _note_limited(self, group: str, now: float) -> None:
        """Count a 429. Writes one aggregate INFO line per group per minute at most.

        Counts only: no address and no hash. The line is written by the next
        429 after the interval, so a quiet period leaves the last count unwritten.
        """
        self._limited[group] = self._limited.get(group, 0) + 1
        last = self._last_logged.get(group)
        if last is None or now - last >= LOG_INTERVAL_SEC:
            logger.info("rate limit: group=%s limited=%d", group, self._limited[group])
            self._limited[group] = 0
            self._last_logged[group] = now


def rate_limit(group: str) -> Callable[[Request, Response], None]:
    """A FastAPI dependency that limits the route to its group's budget.

    Over the limit it raises 429 `{"detail": "Too many requests"}` with
    `Retry-After`. Otherwise it adds `X-RateLimit-Limit` and
    `X-RateLimit-Remaining` to the response. No limiter on `app.state`, or a
    disabled one, means no limit.
    """
    if group not in GROUPS:
        raise ValueError(f"unknown rate limit group: {group}")

    def dependency(request: Request, response: Response) -> None:
        limiter: RateLimiter | None = getattr(request.app.state, "rate_limiter", None)
        if limiter is None or not limiter.enabled:
            return
        decision = limiter.check(group, client_ip(request, limiter.trusted_hops))
        headers = {
            "X-RateLimit-Limit": str(decision.limit),
            "X-RateLimit-Remaining": str(decision.remaining),
        }
        if not decision.allowed:
            headers["Retry-After"] = str(decision.retry_after)
            raise HTTPException(status_code=429, detail=TOO_MANY_REQUESTS, headers=headers)
        response.headers.update(headers)

    # Lets tests check which group a route uses.
    dependency.group = group  # type: ignore[attr-defined]
    return dependency
