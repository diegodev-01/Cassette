from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from pydantic import BaseModel, TypeAdapter, ValidationError

from app.net.rate_limit import rate_limit
from app.telemetry import get_telemetry_store, queue_event, telemetry_allowed
from app.telemetry.events import client_event
from app.telemetry.models import MAX_BODY_BYTES, TelemetryEvent
from app.telemetry.store import TelemetryStore

router = APIRouter()

_EVENT = TypeAdapter(TelemetryEvent)


class TelemetryAccepted(BaseModel):
    # False when the request opted out. Nothing about the event is echoed.
    accepted: bool


async def _read_body(request: Request) -> bytes:
    """The body, read only up to `MAX_BODY_BYTES`. Over it: 413 before reading on."""
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            too_big = int(declared) > MAX_BODY_BYTES
        except ValueError:
            raise HTTPException(status_code=400, detail="Bad request") from None
        if too_big:
            raise HTTPException(status_code=413, detail="Payload too large")
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_BODY_BYTES:
            raise HTTPException(status_code=413, detail="Payload too large")
    return bytes(body)


@router.post(
    "/telemetry",
    status_code=202,
    response_model=TelemetryAccepted,
    dependencies=[Depends(rate_limit("telemetry"))],
)
async def post_telemetry(
    request: Request,
    background_tasks: BackgroundTasks,
    store: Annotated[TelemetryStore, Depends(get_telemetry_store)],
    allowed: Annotated[bool, Depends(telemetry_allowed)],
) -> TelemetryAccepted:
    """Record one frontend event (`track_played` or `tape_shared`) in the background.

    The body is read by hand so the size is capped before parsing and a bad
    body gets a fixed 422 that never echoes the input.
    """
    raw = await _read_body(request)
    try:
        body = _EVENT.validate_json(raw)
    except ValidationError:
        raise HTTPException(status_code=422, detail="Invalid event") from None
    queue_event(background_tasks, store, allowed, lambda: client_event(body))
    return TelemetryAccepted(accepted=allowed)
