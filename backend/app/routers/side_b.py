from typing import Annotated

import httpx
from fastapi import APIRouter, Depends

from app.aggregator.base import SourceAdapter
from app.config import Settings, get_settings
from app.dataset import FeatureIndex
from app.models.side_b import RecommendSideBRequest, RecommendSideBResponse
from app.recommender import VectorIndex
from app.recommender.discovery import DeezerDiscovery
from app.recommender.live_cache import LiveCache
from app.recommender.resolve import build_side_b
from app.routers.search import (
    get_adapters,
    get_feature_index,
    get_http_client,
    get_live_cache,
    get_vector_index,
)

router = APIRouter()


@router.post("/recommend-side-b", response_model=RecommendSideBResponse)
async def recommend_side_b(
    body: RecommendSideBRequest,
    client: Annotated[httpx.AsyncClient, Depends(get_http_client)],
    adapters: Annotated[list[SourceAdapter], Depends(get_adapters)],
    settings: Annotated[Settings, Depends(get_settings)],
    feature_index: Annotated[FeatureIndex, Depends(get_feature_index)],
    vector_index: Annotated[VectorIndex | None, Depends(get_vector_index)],
    cache: Annotated[LiveCache, Depends(get_live_cache)],
) -> RecommendSideBResponse:
    return await build_side_b(
        body.side_a_tracks,
        body.intent,
        body.max_side_sec,
        vector_index=vector_index,
        feature_index=feature_index,
        adapters=adapters,
        client=client,
        settings=settings,
        # Discovery shares the request's client and per-source timeout. Without
        # a client there is nothing to look up with.
        discovery=(
            DeezerDiscovery(
                client, settings.source_timeout_sec, feature_index, cache=cache
            )
            if settings.side_b_discovery_enabled and client is not None
            else None
        ),
    )
