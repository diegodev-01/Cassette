from typing import Annotated

import httpx
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, StringConstraints

from app.aggregator.base import SourceAdapter
from app.aggregator.lookup import resolve_track_ids
from app.config import Settings, get_settings
from app.dataset import FeatureIndex
from app.models.track import TRACK_ID_PATTERN, Track
from app.net.rate_limit import rate_limit
from app.routers.search import get_adapters, get_feature_index, get_http_client

router = APIRouter()

MAX_RESOLVE_IDS = 100

TrackId = Annotated[str, StringConstraints(pattern=TRACK_ID_PATTERN)]


class ResolveRequest(BaseModel):
    track_ids: list[TrackId] = Field(min_length=1, max_length=MAX_RESOLVE_IDS)


class ResolveResponse(BaseModel):
    tracks: list[Track]


@router.post(
    "/tracks/resolve",
    response_model=ResolveResponse,
    dependencies=[Depends(rate_limit("resolve"))],
)
async def resolve_tracks(
    body: ResolveRequest,
    client: Annotated[httpx.AsyncClient, Depends(get_http_client)],
    adapters: Annotated[list[SourceAdapter], Depends(get_adapters)],
    settings: Annotated[Settings, Depends(get_settings)],
    feature_index: Annotated[FeatureIndex, Depends(get_feature_index)],
) -> ResolveResponse:
    tracks = await resolve_track_ids(
        body.track_ids, adapters, client, settings, feature_index
    )
    return ResolveResponse(tracks=tracks)
