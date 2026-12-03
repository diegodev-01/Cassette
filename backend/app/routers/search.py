from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel

from app.aggregator import aggregate
from app.aggregator.base import SourceAdapter
from app.config import Settings, get_settings
from app.models.track import Track

router = APIRouter()


class SearchResponse(BaseModel):
    tracks: list[Track]


def get_http_client(request: Request) -> httpx.AsyncClient:
    return request.app.state.http_client


def get_adapters(request: Request) -> list[SourceAdapter]:
    return request.app.state.adapters


@router.get("/search", response_model=SearchResponse)
async def search(
    q: Annotated[str, Query(min_length=1, max_length=200, pattern=r"\S")],
    client: Annotated[httpx.AsyncClient, Depends(get_http_client)],
    adapters: Annotated[list[SourceAdapter], Depends(get_adapters)],
    settings: Annotated[Settings, Depends(get_settings)],
    limit: Annotated[int, Query(ge=1, le=50)] = 20,
) -> SearchResponse:
    tracks = await aggregate(
        adapters, client, q, limit, settings.source_timeout_sec
    )
    return SearchResponse(tracks=tracks)
