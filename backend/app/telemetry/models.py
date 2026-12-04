"""Request body of `POST /telemetry`: events the frontend reports.

Strict on purpose: unknown fields are rejected (`extra="forbid"`), strings are
enums or patterns, and there is no free text, so nothing identifying can ride
along. The raw body is also capped at `MAX_BODY_BYTES`.
"""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, field_validator

from app.models.side_b import Languages, TrackId, _unique_languages
from app.recommender.language import LanguageCode

MAX_BODY_BYTES = 1024

ShareMethod = Literal[
    "copy_bar",
    "copy_modal",
    "qr_svg",
    "qr_png",
    "native_share",
    "email",
    "whatsapp",
    "telegram",
    "x",
    "nfc",
]


class _Event(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TrackPlayed(_Event):
    event: Literal["track_played"]
    track_id: TrackId
    side: Literal["A", "B"]
    # Where the track came from: `live`, `catalog`, or null for a Side A track.
    origin: Literal["live", "catalog"] | None = None
    intent: Literal["SAME_VIBE", "DEEP_CUT_DISCOVERY", "PLOT_TWIST"] | None = None
    language: LanguageCode | None = None
    # True when only the preview was played.
    preview: StrictBool


class TapeShared(_Event):
    event: Literal["tape_shared"]
    method: ShareMethod
    format: Literal["C-60", "C-90"]
    side_a_count: Annotated[StrictInt, Field(ge=0, le=100)]
    side_b_count: Annotated[StrictInt, Field(ge=0, le=100)]
    languages: Languages = Field(default_factory=list)

    _languages_unique = field_validator("languages")(_unique_languages)


TelemetryEvent = Annotated[TrackPlayed | TapeShared, Field(discriminator="event")]
