"""Request and response models of `POST /recommend-side-b`.

See design.md "API Contracts". `explainability_note` belongs to the Side B
entry, not to `Track`.
"""

from typing import Annotated

from pydantic import BaseModel, Field

from app.models.track import Track
from app.recommender.models import Intent, SideBReason


class RecommendSideBRequest(BaseModel):
    side_a_tracks: Annotated[list[Track], Field(min_length=1, max_length=100)]
    intent: Intent
    # Full Side B capacity in seconds (C-90 = 45 min/side = 2700).
    max_side_sec: Annotated[int, Field(ge=60, le=2700)]


class SideBEntry(BaseModel):
    track: Track
    explainability_note: str


class RecommendSideBResponse(BaseModel):
    side_b_tracks: list[SideBEntry] = Field(default_factory=list)
    # Set only when `side_b_tracks` is empty.
    reason: SideBReason | None = None
