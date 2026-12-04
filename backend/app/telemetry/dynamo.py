"""The DynamoDB telemetry store. Item layout and size guard: `app.telemetry.items`.

Safety rules, all enforced here:

* `record` never raises. Every failure (client creation, credentials, a
  `ClientError` such as `ProvisionedThroughputExceededException`, botocore
  errors, timeouts) is swallowed, counted, and logged as one WARNING per
  minute at most with the error class (plus the AWS error code of a `ClientError`,
  a fixed name). Messages can carry ARNs, table
  names or request ids, so they are never logged.
* Writes are limited by a token bucket (`TELEMETRY_MAX_WRITES_PER_SEC`). An
  event over the rate is dropped and counted, never queued. Every item is at
  most 1000 bytes, so it costs at most 1 write unit, and with a bucket of one
  token the writes in any second stay at or below the rate. The default of 4
  keeps them under the 5 WCU of the free tier.
* An item that cannot be trimmed under 1000 bytes is not written.
* Credentials are never read by this code. boto3 finds them in its standard
  chain. Without any, the store turns itself off on first use.
"""

import logging
import re
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from app.telemetry.items import build_item, fit_item, to_dynamo

logger = logging.getLogger(__name__)

# Log at most one failure WARNING in this many seconds.
WARN_INTERVAL_SEC = 60.0

_SAFE_CODE = re.compile(r"[A-Za-z0-9_.]{1,64}")


def _aws_error_code(exc: Exception) -> str | None:
    """The AWS error code of a `ClientError` (a fixed name such as
    `ProvisionedThroughputExceededException`), or None. Never the message."""
    response = getattr(exc, "response", None)
    error = response.get("Error") if isinstance(response, dict) else None
    code = error.get("Code") if isinstance(error, dict) else None
    return code if isinstance(code, str) and _SAFE_CODE.fullmatch(code) else None


class TokenBucket:
    """A token bucket of one token: events are spaced at least `1 / rate` apart.

    A larger bucket would allow short bursts above the rate. With one token the
    writes in any one-second window never exceed `rate`.
    """

    def __init__(self, rate_per_sec: float, clock: Callable[[], float] = time.monotonic) -> None:
        self._rate = rate_per_sec
        self._clock = clock
        self._tokens = 1.0
        self._updated = clock()
        self._lock = threading.Lock()

    def take(self) -> bool:
        with self._lock:
            now = self._clock()
            self._tokens = min(1.0, self._tokens + max(0.0, now - self._updated) * self._rate)
            self._updated = now
            if self._tokens >= 1.0:
                self._tokens -= 1.0
                return True
            return False


def _default_client(region: str) -> Any:
    import boto3
    from botocore.config import Config

    # DynamoDB answers in single-digit milliseconds, so 1 s to connect and 1 s
    # to read are generous, and a slow endpoint cannot hold a worker thread for
    # long. In botocore's standard mode `max_attempts` counts retries, so 2
    # means one try plus up to two retries, which covers a transient error. The
    # worst case is about 6 s of one background thread (3 tries of 2 s) plus
    # backoff, and the write-rate guard bounds how many can be waiting.
    config = Config(
        connect_timeout=1,
        read_timeout=1,
        retries={"max_attempts": 2, "mode": "standard"},
    )
    return boto3.client("dynamodb", region_name=region, config=config)


def _default_credentials_present() -> bool:
    import boto3

    return boto3.Session().get_credentials() is not None


class DynamoTelemetryStore:
    def __init__(
        self,
        table: str,
        region: str,
        *,
        ttl_days: int = 180,
        max_writes_per_sec: int = 4,
        client: Any | None = None,
        client_factory: Callable[[str], Any] = _default_client,
        credentials_present: Callable[[], bool] = _default_credentials_present,
        clock: Callable[[], float] = time.monotonic,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._table = table
        self._region = region
        self._ttl_days = ttl_days
        self._client = client
        self._client_factory = client_factory
        self._credentials_present = credentials_present
        self._clock = clock
        self._now = now
        self._bucket = TokenBucket(max_writes_per_sec, clock)
        self._setup_lock = threading.Lock()
        self._checked = client is not None
        self._off = False
        self._last_warned: float | None = None
        # Counters, for tests and diagnostics.
        self.written = 0
        self.failed = 0
        self.dropped_rate = 0
        self.dropped_size = 0
        self.dropped_attributes = 0

    @property
    def off(self) -> bool:
        """True once the first use found no AWS credentials or no usable client."""
        return self._off

    def _ready(self) -> Any | None:
        """The client, created on first use. None (and the store off) without credentials."""
        if self._checked:
            return self._client
        with self._setup_lock:
            if not self._checked:
                if self._credentials_present():
                    self._client = self._client_factory(self._region)
                else:
                    self._off = True
                    logger.info("telemetry is off: no AWS credentials found")
                self._checked = True
        return self._client

    def record(self, event: dict[str, Any]) -> None:
        try:
            if self._off:
                return
            item, dropped = build_item(event, self._now(), self._ttl_days)
            self.dropped_attributes += dropped
            fitted = fit_item(item)
            if fitted is None:
                self.dropped_size += 1
                return
            if not self._bucket.take():
                self.dropped_rate += 1
                return
            client = self._ready()
            if client is None:
                return
            client.put_item(
                TableName=self._table,
                Item={name: to_dynamo(value) for name, value in fitted.items()},
            )
            self.written += 1
        except Exception as exc:  # noqa: BLE001 - telemetry must never break a request
            self._failure(exc)

    def _failure(self, exc: Exception) -> None:
        self.failed += 1
        now = self._clock()
        if self._last_warned is not None and now - self._last_warned < WARN_INTERVAL_SEC:
            return
        self._last_warned = now
        code = _aws_error_code(exc)
        detail = f" code={code}" if code else ""
        logger.warning(
            "telemetry write failed error=%s%s failures=%d", type(exc).__name__, detail, self.failed
        )
