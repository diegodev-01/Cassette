"""Internal Side B engine types. They are not the public API contract."""

from dataclasses import dataclass, field
from enum import StrEnum

from app.dataset.schema import DatasetRow
from app.recommender.genres import GenreMatch, GenreProfile


class Intent(StrEnum):
    SAME_VIBE = "SAME_VIBE"
    DEEP_CUT_DISCOVERY = "DEEP_CUT_DISCOVERY"
    PLOT_TWIST = "PLOT_TWIST"


class SideBReason(StrEnum):
    """Why a Side B result is empty. The values are the API `reason` strings."""

    INSUFFICIENT_AUDIO_FEATURES = "insufficient_audio_features"
    DATASET_UNAVAILABLE = "dataset_unavailable"
    NO_CANDIDATES = "no_candidates"
    NO_PLAYABLE_MATCHES = "no_playable_matches"


@dataclass(frozen=True)
class SideBCandidate:
    """A dataset row picked for Side B.

    `match` is the genre information the notes use: its bucket and the genre it
    shares or relates to. None when the Side A has no genre information.
    """

    row: DatasetRow
    score: float
    explainability_note: str = ""
    match: GenreMatch | None = None


@dataclass(frozen=True)
class ProfileCounts:
    """How the Side A tracks fed the mood profile.

    `exact`: features from the request or the dataset lookup. `artist`,
    `genre` and `default`: estimated, by the tier that succeeded (see
    `app.recommender.estimate`). `ignored`: tracks that cannot be used at all.
    The five counts add up to the number of Side A tracks, for every reason.
    """

    exact: int = 0
    artist: int = 0
    genre: int = 0
    default: int = 0
    ignored: int = 0

    @property
    def estimated(self) -> int:
        return self.artist + self.genre + self.default

    @property
    def total(self) -> int:
        return self.exact + self.estimated + self.ignored


@dataclass(frozen=True)
class SideBResult:
    intent: Intent
    entries: list[SideBCandidate] = field(default_factory=list)
    reason: SideBReason | None = None
    # Weighted mean `{energy, valence, tempo}` of the Side A tracks, estimates
    # included.
    profile: dict[str, float] | None = None
    # `counts.total == len(side_a)`, for every reason.
    counts: ProfileCounts = field(default_factory=ProfileCounts)
    # Tempo of the last Side A track that contributes to the profile (it may be
    # estimated): where smoothing starts.
    last_tempo: float | None = None
    # Weighted genres of the Side A. Empty (falsy) when no Side A track has
    # genre information, in which case ranking and notes ignore genre.
    genre_profile: GenreProfile = field(default_factory=GenreProfile.empty)
