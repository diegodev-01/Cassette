"""FastAPI helpers for telemetry: opt-out, store lookup and safe queuing."""

import logging
from collections.abc import Callable
from typing import Any

from fastapi import BackgroundTasks, Request

from app.telemetry.store import NullTelemetryStore, TelemetryStore

logger = logging.getLogger(__name__)

_NULL_STORE = NullTelemetryStore()


def telemetry_allowed(request: Request) -> bool:
    """False when the request carries an opt-out signal: nothing may be recorded.

    The signals are `Sec-GPC: 1` (Global Privacy Control), `DNT: 1`, and
    `X-Cassette-Telemetry: off`, which the frontend sends when the user opts
    out in the app.
    """
    headers = request.headers
    if headers.get("sec-gpc", "").strip() == "1":
        return False
    if headers.get("dnt", "").strip() == "1":
        return False
    return headers.get("x-cassette-telemetry", "").strip().lower() != "off"


def get_telemetry_store(request: Request) -> TelemetryStore:
    """The store on `app.state`, or a no-op one when the lifespan did not set it."""
    store = getattr(request.app.state, "telemetry", None)
    return store if store is not None else _NULL_STORE


def _record_safely(store: TelemetryStore, event: dict[str, Any]) -> None:
    try:
        store.record(event)
    except Exception as exc:  # noqa: BLE001 - a store must never break a request
        logger.warning("telemetry store raised error=%s", type(exc).__name__)


def queue_event(
    background_tasks: BackgroundTasks,
    store: TelemetryStore,
    allowed: bool,
    build: Callable[[], dict[str, Any]],
) -> bool:
    """Queue an event to be recorded after the response. Returns whether it was queued.

    Nothing is built when the request opted out or the store does nothing.
    Building the event is guarded too: a failure there must not change the
    response.
    """
    if not allowed or isinstance(store, NullTelemetryStore):
        return False
    try:
        event = build()
    except Exception as exc:  # noqa: BLE001 - telemetry must never break a request
        logger.warning("telemetry event not built error=%s", type(exc).__name__)
        return False
    background_tasks.add_task(_record_safely, store, event)
    return True
