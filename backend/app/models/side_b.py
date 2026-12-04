"""Request and response models of `POST /recommend-side-b`.

See design.md "API Contracts". `explainability_note` belongs to the Side B
entry, not to `Track`.
"""

from collections.abc import Sequence
from typing import Annotated

from pydantic import BaseModel, Field, StringConstraints, field_validator, model_validator

from app.models.track import TRACK_ID_PATTERN, Track
from app.recommender.language import SUPPORTED_LANGUAGES, LanguageCode
from app.recommender.models import (
    FallbackReason,
    Intent,
    Origin,
    ReplaceReason,
    SideBReason,
)

TrackId = Annotated[str, StringConstraints(pattern=TRACK_ID_PATTERN)]

MAX_EXCLUDED_IDS = 300

# A selection of languages: the supported codes, no repeats. Empty is "Any".
Languages = Annotated[list[LanguageCode], Field(max_length=len(SUPPORTED_LANGUAGES))]


def _unique_languages(languages: list[str]) -> list[str]:
    if len(set(languages)) != len(languages):
        raise ValueError("languages must not repeat a code")
    return languages


class RecommendSideBRequest(BaseModel):
    side_a_tracks: Annotated[list[Track], Field(min_length=1, max_length=100)]
    intent: Intent
    # Full Side B capacity in seconds (C-90 = 45 min/side = 2700).
    max_side_sec: Annotated[int, Field(ge=60, le=2700)]
    # Tracks that must not appear in the result ("Regenerate all" sends the
    # current Side B). Same shape as `POST /tracks/resolve` IDs.
    exclude_track_ids: Annotated[list[TrackId], Field(max_length=MAX_EXCLUDED_IDS)] = Field(
        default_factory=list
    )
    # Allowed languages for Side B (ISO 639-1, see `app.recommender.language`).
    # Empty or omitted: any language.
    languages: Languages = Field(default_factory=list)

    _languages_unique = field_validator("languages")(_unique_languages)


class SideBEntry(BaseModel):
    track: Track
    explainability_note: str
    # `live`: found through an external catalog lookup for this request.
    # `catalog`: picked from the mood dataset.
    origin: Origin
    # Detected language of the track (ISO 639-1), or None when unknown.
    language: str | None = None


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


class SourceMix(BaseModel):
    """How many Side B entries are `live` and how many are `catalog`."""

    live: Annotated[int, Field(ge=0)]
    catalog: Annotated[int, Field(ge=0)]


class LanguageMix(BaseModel):
    """How the Side B tracks stand against the requested language pool.

    `in_pool`: detected and allowed. `unknown`: not detected, in a pool with a
    Latin-script language. `out_of_pool`: detected and not allowed (or not
    detected in a pool without a Latin-script language). Without a restriction
    `in_pool` is every track with a detected language and `unknown` the rest.
    """

    in_pool: Annotated[int, Field(ge=0)]
    unknown: Annotated[int, Field(ge=0)]
    out_of_pool: Annotated[int, Field(ge=0)]


class RecommendSideBResponse(BaseModel):
    side_b_tracks: list[SideBEntry] = Field(default_factory=list)
    # Set only when `side_b_tracks` is empty.
    reason: SideBReason | None = None
    # Present for every reason, including an empty result.
    profile_match: ProfileMatch
    # `live + catalog == len(side_b_tracks)`.
    source_mix: SourceMix
    # Why the catalog filled in, or `none`.
    fallback_reason: FallbackReason
    # `in_pool + unknown + out_of_pool == len(side_b_tracks)`.
    language_mix: LanguageMix
    # True when any track outside the requested pool was used to fill the side.
    language_fallback: bool = False

    @model_validator(mode="after")
    def _mix_adds_up(self) -> "RecommendSideBResponse":
        if self.source_mix.live + self.source_mix.catalog != len(self.side_b_tracks):
            raise ValueError("source_mix must add up to the number of side_b_tracks")
        mix = self.language_mix
        if mix.in_pool + mix.unknown + mix.out_of_pool != len(self.side_b_tracks):
            raise ValueError("language_mix must add up to the number of side_b_tracks")
        return self


MAX_REPLACE_SIDE_B = 60


def replace_budget(
    max_side_sec: int, side_b_tracks: Sequence[Track], replace_index: int
) -> int:
    """Seconds left for the replacement: the capacity minus the other tracks."""
    return max_side_sec - sum(
        track.duration_sec for i, track in enumerate(side_b_tracks) if i != replace_index
    )


class ReplaceSideBRequest(BaseModel):
    """Request of `POST /recommend-side-b/replace`: swap one track of a Side B.

    `side_b_tracks` is the current Side B in tape order. The track at
    `replace_index` is the one to replace. The replacement must fit in
    `max_side_sec` minus the other tracks; a request with no room left is a 422.
    """

    side_a_tracks: Annotated[list[Track], Field(min_length=1, max_length=100)]
    intent: Intent
    max_side_sec: Annotated[int, Field(ge=60, le=2700)]
    side_b_tracks: Annotated[list[Track], Field(min_length=1, max_length=MAX_REPLACE_SIDE_B)]
    replace_index: Annotated[int, Field(ge=0)]
    exclude_track_ids: Annotated[list[TrackId], Field(max_length=MAX_EXCLUDED_IDS)] = Field(
        default_factory=list
    )
    languages: Languages = Field(default_factory=list)

    _languages_unique = field_validator("languages")(_unique_languages)

    @model_validator(mode="after")
    def _index_and_budget(self) -> "ReplaceSideBRequest":
        if self.replace_index >= len(self.side_b_tracks):
            raise ValueError("replace_index is out of range of side_b_tracks")
        if replace_budget(self.max_side_sec, self.side_b_tracks, self.replace_index) <= 0:
            raise ValueError("no time is left for a replacement in max_side_sec")
        return self


class ReplaceSideBResponse(BaseModel):
    """Response of `POST /recommend-side-b/replace`.

    `entry` is the replacement, or None with `reason: "no_replacement"` when
    nothing fits. Its note is built for its position, with the transition
    suffix relative to the previous track of the list.
    """

    entry: SideBEntry | None = None
    reason: ReplaceReason | None = None
    profile_match: ProfileMatch
    fallback_reason: FallbackReason

    @model_validator(mode="after")
    def _reason_iff_no_entry(self) -> "ReplaceSideBResponse":
        if (self.entry is None) != (self.reason is not None):
            raise ValueError("reason is set exactly when entry is null")
        return self
