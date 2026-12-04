import json
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

DEFAULT_CORS_ORIGINS = ["http://localhost:5173", "http://localhost:4173"]

# The API never uses cookies or other credentialed requests, so CORS does not
# allow credentials. A wildcard origin is only acceptable while this is False,
# and the settings validator below enforces it.
CORS_ALLOW_CREDENTIALS = False


def parse_origins(value: Any) -> Any:
    """A list of origins from a comma-separated string, a JSON list or a list.

    Whitespace is trimmed and empty items are dropped. Anything else (for
    example a number) is returned unchanged for pydantic to reject.
    """
    if isinstance(value, str):
        text = value.strip()
        if text.startswith(("[", "{")):
            try:
                value = json.loads(text)
            except ValueError as exc:
                raise ValueError("origins must be a comma-separated list or a JSON list") from exc
            if not isinstance(value, list):
                raise ValueError("origins must be a comma-separated list or a JSON list")
        else:
            value = text.split(",")
    if isinstance(value, (list, tuple)):
        if not all(isinstance(item, str) for item in value):
            raise ValueError("every origin must be a string")
        return [item.strip() for item in value if item.strip()]
    return value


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
    # by default. A comma-separated list or a JSON list in env. `NoDecode` keeps
    # pydantic-settings from JSON-decoding the value before the validator runs.
    # An empty value means the default.
    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: list(DEFAULT_CORS_ORIGINS)
    )
    # Same format, and it wins over `cors_origins` when both are set. This is the
    # name used for deployments (`ALLOWED_ORIGINS` on Render). None when unset
    # or empty.
    allowed_origins: Annotated[list[str] | None, NoDecode] = None

    # Reverse proxies in front of the app whose `X-Forwarded-For` entry is
    # trusted for the client IP (see `app.net.client_ip`). 0 uses the socket
    # address. On Render set 1: the platform's proxy appends the address it
    # saw, and the entries before it are whatever the client sent.
    trusted_proxy_hops: int = Field(default=0, ge=0, le=3)

    # Per-IP rate limits (see `app.net.rate_limit`): requests per minute for
    # each route group. In memory, per process.
    rate_limit_enabled: bool = True
    rate_limit_search_per_min: int = Field(default=60, ge=1, le=1000)
    rate_limit_resolve_per_min: int = Field(default=30, ge=1, le=1000)
    rate_limit_side_b_per_min: int = Field(default=10, ge=1, le=1000)
    rate_limit_replace_per_min: int = Field(default=30, ge=1, le=1000)
    rate_limit_telemetry_per_min: int = Field(default=120, ge=1, le=1000)

    # Anonymous usage telemetry in DynamoDB (see `app.telemetry`). It is only
    # on when `telemetry_enabled` is true, a table and a region are set, and
    # boto3 finds AWS credentials (its standard chain: never read here).
    telemetry_enabled: bool = True
    # Empty means off.
    telemetry_table: str = ""
    aws_region: str = ""
    # Events beyond this rate are dropped. Items are at most 1 KB, so each is
    # one write unit, and the default stays under the 5 WCU of the free tier.
    telemetry_max_writes_per_sec: int = Field(default=4, ge=1, le=20)
    # Days after which DynamoDB's TTL may delete an event.
    telemetry_ttl_days: int = Field(default=180, ge=1, le=3650)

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

    @property
    def rate_limits(self) -> dict[str, int]:
        """Requests per minute by route group."""
        return {
            "search": self.rate_limit_search_per_min,
            "resolve": self.rate_limit_resolve_per_min,
            "side_b": self.rate_limit_side_b_per_min,
            "replace": self.rate_limit_replace_per_min,
            "telemetry": self.rate_limit_telemetry_per_min,
        }

    @field_validator("telemetry_table", "aws_region", mode="before")
    @classmethod
    def _strip_text(cls, value: Any) -> Any:
        return value.strip() if isinstance(value, str) else value

    @field_validator("cors_origins", mode="before")
    @classmethod
    def _parse_cors_origins(cls, value: Any) -> Any:
        parsed = parse_origins(value)
        return parsed if parsed != [] else list(DEFAULT_CORS_ORIGINS)

    @field_validator("allowed_origins", mode="before")
    @classmethod
    def _parse_allowed_origins(cls, value: Any) -> Any:
        parsed = parse_origins(value)
        return parsed if parsed != [] else None

    @property
    def origins_conflict(self) -> bool:
        """Whether both `ALLOWED_ORIGINS` and `CORS_ORIGINS` were given."""
        return self.allowed_origins is not None and "cors_origins" in self.model_fields_set

    @property
    def effective_cors_origins(self) -> list[str]:
        """The origins CORS allows: `allowed_origins` when set, else `cors_origins`."""
        return self.allowed_origins if self.allowed_origins is not None else self.cors_origins

    @model_validator(mode="after")
    def _no_wildcard_with_credentials(self) -> "Settings":
        if CORS_ALLOW_CREDENTIALS and "*" in self.effective_cors_origins:
            raise ValueError("a wildcard CORS origin cannot be combined with credentials")
        return self

    @field_validator("log_level", mode="before")
    @classmethod
    def _normalize_log_level(cls, value: Any) -> Any:
        return value.strip().upper() if isinstance(value, str) else value


@lru_cache
def get_settings() -> Settings:
    return Settings()
