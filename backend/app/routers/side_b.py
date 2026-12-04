from typing import Annotated

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends

from app.aggregator.base import SourceAdapter
from app.config import Settings, get_settings
from app.dataset import FeatureIndex
from app.models.side_b import (
    RecommendSideBRequest,
    RecommendSideBResponse,
    ReplaceSideBRequest,
    ReplaceSideBResponse,
)
from app.net.rate_limit import rate_limit
from app.recommender import VectorIndex
from app.recommender.engine import catalog_available
from app.recommender.discovery import LiveDiscovery
from app.recommender.live_cache import LiveCache
from app.recommender.replace import build_replacement
from app.recommender.resolve import build_side_b_with_telemetry
from app.routers.search import (
    get_adapters,
    get_feature_index,
    get_http_client,
    get_live_cache,
    get_vector_index,
)
from app.telemetry import get_telemetry_store, queue_event, telemetry_allowed
from app.telemetry.events import side_b_generated, track_replaced
from app.telemetry.store import TelemetryStore

router = APIRouter()


def _live_provider(
    client: httpx.AsyncClient | None,
    settings: Settings,
    feature_index: FeatureIndex,
    cache: LiveCache,
    max_requests: int,
) -> LiveDiscovery | None:
    """The live provider of one request, or None when live is off or has no client.

    It shares the request's client and per-source timeout, and the process-wide
    cache.
    """
    if not settings.side_b_live_enabled or client is None:
        return None
    return LiveDiscovery(
        client,
        settings.source_timeout_sec,
        feature_index,
        max_requests=max_requests,
        cache=cache,
        audius_app_name=settings.audius_app_name,
    )


@router.post(
    "/recommend-side-b",
    response_model=RecommendSideBResponse,
    dependencies=[Depends(rate_limit("side_b"))],
)
async def recommend_side_b(
    body: RecommendSideBRequest,
    client: Annotated[httpx.AsyncClient, Depends(get_http_client)],
    adapters: Annotated[list[SourceAdapter], Depends(get_adapters)],
    settings: Annotated[Settings, Depends(get_settings)],
    feature_index: Annotated[FeatureIndex, Depends(get_feature_index)],
    vector_index: Annotated[VectorIndex | None, Depends(get_vector_index)],
    cache: Annotated[LiveCache, Depends(get_live_cache)],
    background_tasks: BackgroundTasks,
    store: Annotated[TelemetryStore, Depends(get_telemetry_store)],
    telemetry_ok: Annotated[bool, Depends(telemetry_allowed)],
) -> RecommendSideBResponse:
    response, telemetry = await build_side_b_with_telemetry(
        body.side_a_tracks,
        body.intent,
        body.max_side_sec,
        vector_index=vector_index,
        feature_index=feature_index,
        adapters=adapters,
        client=client,
        settings=settings,
        live=_live_provider(
            client, settings, feature_index, cache, settings.side_b_live_request_cap
        ),
        exclude_track_ids=body.exclude_track_ids,
        languages=body.languages,
    )
    # Recorded after the response is sent. Nothing here can change it.
    queue_event(
        background_tasks,
        store,
        telemetry_ok,
        lambda: side_b_generated(
            telemetry, response, body.max_side_sec, regenerate=bool(body.exclude_track_ids)
        ),
    )
    return response


@router.post(
    "/recommend-side-b/replace",
    response_model=ReplaceSideBResponse,
    dependencies=[Depends(rate_limit("replace"))],
)
async def replace_side_b_track(
    body: ReplaceSideBRequest,
    client: Annotated[httpx.AsyncClient, Depends(get_http_client)],
    adapters: Annotated[list[SourceAdapter], Depends(get_adapters)],
    settings: Annotated[Settings, Depends(get_settings)],
    feature_index: Annotated[FeatureIndex, Depends(get_feature_index)],
    vector_index: Annotated[VectorIndex | None, Depends(get_vector_index)],
    cache: Annotated[LiveCache, Depends(get_live_cache)],
    background_tasks: BackgroundTasks,
    store: Annotated[TelemetryStore, Depends(get_telemetry_store)],
    telemetry_ok: Annotated[bool, Depends(telemetry_allowed)],
) -> ReplaceSideBResponse:
    response = await build_replacement(
        body.side_a_tracks,
        body.intent,
        body.max_side_sec,
        body.side_b_tracks,
        body.replace_index,
        vector_index=vector_index,
        feature_index=feature_index,
        adapters=adapters,
        client=client,
        settings=settings,
        # Half the full request cap: one slot needs fewer lookups.
        live=_live_provider(
            client, settings, feature_index, cache, max(1, settings.side_b_live_request_cap // 2)
        ),
        exclude_track_ids=body.exclude_track_ids,
        languages=body.languages,
    )
    queue_event(
        background_tasks,
        store,
        telemetry_ok,
        lambda: track_replaced(
            body.intent.value,
            body.languages,
            body.side_b_tracks[body.replace_index].track_id,
            body.replace_index,
            response,
            catalog=catalog_available(vector_index),
        ),
    )
    return response
