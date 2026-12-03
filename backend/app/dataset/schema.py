"""Canonical schema of the local audio-features dataset."""

from typing import Annotated

from pydantic import (
    AliasChoices,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
)

NonEmptyStr = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class DatasetRow(BaseModel):
    """One dataset entry.

    `danceability` lives here only. It is not part of `AudioFeatures` or the
    `Track` contract (see `.kiro/steering/architecture.md`).

    The row id is read from a `track_id` column (the Kaggle-style name) or a
    `dataset_id` column. Internally it is always `dataset_id`, so it is not
    confused with `Track.track_id`.

    Rows are frozen: the indexes share them across requests. Frozen is
    shallow, so `tags` is still a mutable list and must not be modified.
    """

    model_config = ConfigDict(frozen=True)

    dataset_id: NonEmptyStr = Field(
        validation_alias=AliasChoices("track_id", "dataset_id")
    )
    artist: NonEmptyStr
    title: NonEmptyStr
    energy: float = Field(ge=0, le=1, allow_inf_nan=False)
    valence: float = Field(ge=0, le=1, allow_inf_nan=False)
    tempo: float = Field(gt=0, allow_inf_nan=False)
    danceability: float | None = Field(default=None, ge=0, le=1, allow_inf_nan=False)
    tags: list[str] = Field(default_factory=list)
    duration_sec: int | None = Field(default=None, gt=0)
    popularity: int | None = Field(default=None, ge=0, le=100)

    @field_validator("tags")
    @classmethod
    def _clean_tags(cls, tags: list[str]) -> list[str]:
        """Strip each tag and drop empty ones."""
        return [tag.strip() for tag in tags if tag.strip()]
