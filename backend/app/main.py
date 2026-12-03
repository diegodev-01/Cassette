import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.aggregator.adapters import build_adapters
from app.config import get_settings
from app.dataset import feature_index_from_rows, load_rows_safe
from app.recommender import build_vector_index
from app.routers import search

settings = get_settings()

# httpx logs every request URL at INFO, and SoundCloud/Jamendo URLs carry
# client_id in the query string. Keep those lines out of the logs. httpcore
# is the transport layer under httpx and gets the same treatment.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    # One shared client for all sources; per-source timeouts are enforced by
    # the aggregator.
    async with httpx.AsyncClient(
        timeout=settings.source_timeout_sec,
        headers={"User-Agent": "mixtape-resurrection/0.1"},
    ) as client:
        app.state.http_client = client
        app.state.adapters = build_adapters(settings)
        # Both indexes are built from the same rows, loaded once.
        rows = load_rows_safe(settings.dataset_path)
        app.state.feature_index = feature_index_from_rows(rows)
        app.state.vector_index = build_vector_index(rows)
        yield


app = FastAPI(title="Mixtape Resurrection API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(search.router)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}
