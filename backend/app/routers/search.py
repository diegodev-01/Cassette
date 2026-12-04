from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel

from app.aggregator import aggregate
from app.aggregator.base import SourceAdapter
from app.config import Settings, get_settings
from app.dataset import FeatureIndex, enrich_tracks
from app.net.rate_limit import rate_limit
from app.models.track import Track
from app.recommender import VectorIndex
from app.recommender.live_cache import LiveCache

router = APIRouter()


class SearchResponse(BaseModel):
    tracks: list[Track]


def get_http_client(request: Request) -> httpx.AsyncClient:
    return request.app.state.http_client


def get_adapters(request: Request) -> list[SourceAdapter]:
    return request.app.state.adapters


def get_feature_index(request: Request) -> FeatureIndex:
    # Empty when the lifespan has not run or no dataset is configured.
    return getattr(request.app.state, "feature_index", None) or FeatureIndex.empty()


def get_vector_index(request: Request) -> VectorIndex | None:
    # None when the lifespan has not run or no dataset is configured.
    return getattr(request.app.state, "vector_index", None)


def get_live_cache(
    request: Request, settings: Annotated[Settings, Depends(get_settings)]
) -> LiveCache:
    """The process-wide live lookup cache (created on first use without a lifespan)."""
    cache = getattr(request.app.state, "live_cache", None)
    if cache is None:
        cache = LiveCache(
            settings.side_b_live_cache_ttl_sec, settings.side_b_live_cache_max_entries
        )
        request.app.state.live_cache = cache
    return cache


@router.get(
    "/search",
    response_model=SearchResponse,
    dependencies=[Depends(rate_limit("search"))],
)
async def search(
    q: Annotated[str, Query(min_length=1, max_length=200, pattern=r"\S")],
    client: Annotated[httpx.AsyncClient, Depends(get_http_client)],
    adapters: Annotated[list[SourceAdapter], Depends(get_adapters)],
    settings: Annotated[Settings, Depends(get_settings)],
    feature_index: Annotated[FeatureIndex, Depends(get_feature_index)],
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> SearchResponse:
    tracks = await aggregate(
        adapters, client, q, limit, settings.source_timeout_sec
    )
    return SearchResponse(tracks=enrich_tracks(tracks, feature_index))
