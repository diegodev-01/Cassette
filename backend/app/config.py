from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Environment-based configuration. All source credentials are optional."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        # Empty values (as in .env.example) fall back to defaults.
        env_ignore_empty=True,
    )

    # Level of the `app` logger. Standard level names, any case.
    log_level: Literal["CRITICAL", "ERROR", "WARNING", "INFO", "DEBUG"] = "INFO"

    # Per-source timeout; steering requires 1.5s to 2s.
    source_timeout_sec: float = Field(default=1.75, ge=1.5, le=2.0)

    # Overall deadline for building Side B. Live lookups get most of it
    # (`LIVE_DEADLINE_SHARE`), and the dataset fallback gets the rest.
    side_b_resolve_deadline_sec: float = Field(default=8.0, ge=2.0, le=15.0)

    # Live Side B: tracks found through external catalog lookups (Deezer, Audius,
    # iTunes) are the primary source, and the mood dataset only fills what they
    # cannot. Off means dataset-only output.
    side_b_live_enabled: bool = True
    # How many Side A artists to sample for live lookups.
    side_b_live_artist_sample: int = Field(default=3, ge=1, le=5)
    # Most real catalog requests (cache hits excluded) one Side B request makes.
    side_b_live_request_cap: int = Field(default=20, ge=8, le=40)
    # The dataset fills in when live tracks cover less than this share of
    # `max_side_sec`.
    side_b_live_min_fill: float = Field(default=0.85, ge=0.5, le=1.0)

    # In-memory cache of live discovery lookups, shared by the whole process.
    # Deezer preview URLs, which the cache keeps, expire after about 900 s. The
    # client treats a resolved link as fresh for 10 minutes and re-resolves it
    # once on a playback error, so a 300 s default (600 s at most) keeps even
    # the worst case, a link cached just before it was served, near expiry.
    side_b_live_cache_ttl_sec: float = Field(default=300.0, ge=60.0, le=600.0)
    side_b_live_cache_max_entries: int = Field(default=512, ge=16, le=10_000)

    # Overall deadline for `POST /tracks/resolve` (lookups by track ID).
    tracks_resolve_deadline_sec: float = Field(default=8.0, ge=2.0, le=15.0)

    # Allowed CORS origins: the Vite dev server (5173) and `vite preview` (4173)
    # by default. JSON list in env.
    cors_origins: list[str] = ["http://localhost:5173", "http://localhost:4173"]

    spotify_client_id: SecretStr | None = None
    spotify_client_secret: SecretStr | None = None
    soundcloud_client_id: SecretStr | None = None
    jamendo_client_id: SecretStr | None = None

    # Audius is keyless but asks API consumers to identify themselves.
    audius_app_name: str = "mixtape-resurrection"

    dataset_s3_bucket: str | None = None
    dataset_s3_key: str | None = None

    # Local audio-features dataset (.csv or .json). Optional: without it,
    # `audio_features` stays null. Loading from S3 arrives in a later task.
    dataset_path: Path | None = None

    @field_validator("log_level", mode="before")
    @classmethod
    def _normalize_log_level(cls, value: Any) -> Any:
        return value.strip().upper() if isinstance(value, str) else value


@lru_cache
def get_settings() -> Settings:
    return Settings()
