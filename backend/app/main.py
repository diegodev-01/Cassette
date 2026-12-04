import logging
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.aggregator.adapters import build_adapters
from app.config import CORS_ALLOW_CREDENTIALS, get_settings
from app.dataset import (
    DatasetRow,
    FeatureIndex,
    feature_index_from_rows,
    load_rows_safe,
)
from app.logging_config import configure_logging
from app.net.rate_limit import RateLimiter
from app.recommender import VectorIndex, build_vector_index
from app.recommender.live_cache import LiveCache
from app.routers import search, side_b, telemetry, tracks
from app.telemetry import build_telemetry_store

logger = logging.getLogger(__name__)

settings = get_settings()

# httpx logs every request URL at INFO, and SoundCloud/Jamendo URLs carry
# client_id in the query string. Keep those lines out of the logs. httpcore
# is the transport layer under httpx and gets the same treatment.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


def _build_indexes(
    rows: Sequence[DatasetRow], path: Path | None
) -> tuple[FeatureIndex, VectorIndex | None]:
    """Both dataset indexes from the same rows. Never raises.

    The app must start without a dataset. If either build fails, both fall
    back to empty (`FeatureIndex.empty()` and None) and one warning names the
    file and the error class only.
    """
    try:
        return feature_index_from_rows(rows), build_vector_index(rows)
    except Exception as exc:  # noqa: BLE001 - must not stop startup
        logger.warning(
            "dataset indexes not built for %s (%s)",
            path.name if path is not None else "(no dataset)",
            type(exc).__name__,
        )
        return FeatureIndex.empty(), None


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    # First, so the dataset and index lines below are visible.
    configure_logging(settings.log_level)
    if settings.origins_conflict:
        # Names only: the values are never logged.
        logger.warning("ALLOWED_ORIGINS and CORS_ORIGINS are both set; using ALLOWED_ORIGINS")
    # Per-process limiter, keyed by a hash of the client IP (see `app.net`).
    app.state.rate_limiter = RateLimiter(
        settings.rate_limits,
        enabled=settings.rate_limit_enabled,
        trusted_hops=settings.trusted_proxy_hops,
    )
    # No AWS call happens here: credentials are looked up on the first write.
    app.state.telemetry = build_telemetry_store(settings)
    # One shared client for all sources; per-source timeouts are enforced by
    # the aggregator.
    async with httpx.AsyncClient(
        timeout=settings.source_timeout_sec,
        headers={"User-Agent": "mixtape-resurrection/0.1"},
    ) as client:
        app.state.http_client = client
        app.state.adapters = build_adapters(settings)
        # Shared by every request: live Side B lookups are cached per process.
        app.state.live_cache = LiveCache(
            settings.side_b_live_cache_ttl_sec, settings.side_b_live_cache_max_entries
        )
        # Both indexes are built from the same rows, loaded once.
        rows = load_rows_safe(settings.dataset_path)
        app.state.feature_index, app.state.vector_index = _build_indexes(
            rows, settings.dataset_path
        )
        yield


app = FastAPI(title="Cassette API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.effective_cors_origins,
    allow_credentials=CORS_ALLOW_CREDENTIALS,
    allow_methods=["*"],
    allow_headers=["*"],
    # Lets the browser read the rate-limit headers.
    expose_headers=["Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining"],
)

app.include_router(search.router)
app.include_router(side_b.router)
app.include_router(telemetry.router)
app.include_router(tracks.router)


# Liveness only: a constant answer that touches no app state, external API or
# database, so a platform health check can never fail because of a dependency.
# It has no rate limit either. HEAD is allowed for probes that use it.
@app.api_route("/health", methods=["GET", "HEAD"])
async def health() -> dict[str, str]:
    return {"status": "ok"}
