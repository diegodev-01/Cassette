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

    # Overall deadline for resolving Side B candidates to playable tracks. It
    # also bounds discovery, which runs alongside the resolution.
    side_b_resolve_deadline_sec: float = Field(default=8.0, ge=2.0, le=15.0)

    # Side B discovery picks: fresh tracks found through external catalog
    # lookups and blended into the dataset-based recommendations.
    side_b_discovery_enabled: bool = True
    # Largest share of the dataset-based target that discovery may add. At 0 no
    # discovery pick is added.
    side_b_discovery_max_share: float = Field(default=0.3, ge=0.0, le=0.5)
    # How many Side A artists to sample for discovery lookups.
    side_b_discovery_artist_sample: int = Field(default=3, ge=1, le=5)

    # In-memory cache of live discovery lookups, shared by the whole process.
    # The TTL is capped at 15 minutes because Deezer preview URLs, which the
    # cache keeps, are signed for about that long.
    side_b_live_cache_ttl_sec: float = Field(default=600.0, ge=60.0, le=900.0)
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
