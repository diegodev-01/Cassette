"""The telemetry store interface and its simple implementations."""

import copy
import threading
from typing import Any, Protocol


class TelemetryStore(Protocol):
    """Where anonymous events go.

    `record` is synchronous, never raises and returns quickly. It is meant to
    run in a background task, after the response has been sent.
    """

    def record(self, event: dict[str, Any]) -> None: ...


class NullTelemetryStore:
    """Does nothing. Used when telemetry is off or cannot work."""

    def record(self, event: dict[str, Any]) -> None:
        return None


class MemoryTelemetryStore:
    """Keeps events in a list. For tests."""

    def __init__(self) -> None:
        self.events: list[dict[str, Any]] = []
        self._lock = threading.Lock()

    def record(self, event: dict[str, Any]) -> None:
        with self._lock:
            self.events.append(copy.deepcopy(event))
