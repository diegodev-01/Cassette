"""Request and response models of `POST /recommend-side-b`.

See design.md "API Contracts". `explainability_note` belongs to the Side B
entry, not to `Track`.
"""

from typing import Annotated

from pydantic import BaseModel, Field, model_validator

from app.models.track import Track
from app.recommender.models import Intent, Origin, SideBReason


class RecommendSideBRequest(BaseModel):
    side_a_tracks: Annotated[list[Track], Field(min_length=1, max_length=100)]
    intent: Intent
    # Full Side B capacity in seconds (C-90 = 45 min/side = 2700).
    max_side_sec: Annotated[int, Field(ge=60, le=2700)]


class SideBEntry(BaseModel):
    track: Track
    explainability_note: str
    # `catalog`: picked from the mood dataset. `discovery`: a fresh pick found
    # through an external catalog lookup.
    origin: Origin


class EstimatedBy(BaseModel):
    """Estimated Side A tracks, by the cascade tier that supplied the features."""

    artist: Annotated[int, Field(ge=0)]
    genre: Annotated[int, Field(ge=0)]
    default: Annotated[int, Field(ge=0)]


class ProfileMatch(BaseModel):
    """Where the Side A mood profile came from.

    `exact`: tracks whose features came from the request or the dataset lookup.
    `estimated`: tracks whose features were estimated, split in `estimated_by`
    (`artist`: mean of the dataset rows by that artist; `genre`: from the
    tags; `default`: the dataset average). `ignored`: tracks that cannot be
    used at all.

    `exact + estimated + ignored` is the number of Side A tracks sent, and
    `sum(estimated_by) == estimated`.
    """

    exact: Annotated[int, Field(ge=0)]
    estimated: Annotated[int, Field(ge=0)]
    ignored: Annotated[int, Field(ge=0)]
    estimated_by: EstimatedBy

    @model_validator(mode="after")
    def _estimated_by_adds_up(self) -> "ProfileMatch":
        by = self.estimated_by
        if by.artist + by.genre + by.default != self.estimated:
            raise ValueError("estimated_by must add up to estimated")
        return self


class RecommendSideBResponse(BaseModel):
    side_b_tracks: list[SideBEntry] = Field(default_factory=list)
    # Set only when `side_b_tracks` is empty.
    reason: SideBReason | None = None
    # Present for every reason, including an empty result.
    profile_match: ProfileMatch
