"""Canonical schema of the local audio-features dataset."""

from typing import Annotated

from pydantic import BaseModel, Field, StringConstraints, field_validator

NonEmptyStr = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class DatasetRow(BaseModel):
    """One dataset entry.

    `danceability` lives here only. It is not part of `AudioFeatures` or the
    `Track` contract (see `.kiro/steering/architecture.md`).
    """

    dataset_id: NonEmptyStr
    artist: NonEmptyStr
    title: NonEmptyStr
    energy: float = Field(ge=0, le=1, allow_inf_nan=False)
    valence: float = Field(ge=0, le=1, allow_inf_nan=False)
    tempo: float = Field(gt=0, allow_inf_nan=False)
    danceability: float | None = Field(default=None, ge=0, le=1, allow_inf_nan=False)
    tags: list[str] = Field(default_factory=list)
    duration_sec: int | None = Field(default=None, gt=0)

    @field_validator("tags")
    @classmethod
    def _clean_tags(cls, tags: list[str]) -> list[str]:
        """Strip each tag and drop empty ones."""
        return [tag.strip() for tag in tags if tag.strip()]
