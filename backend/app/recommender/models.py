"""Internal Side B engine types. They are not the public API contract."""

from dataclasses import dataclass, field
from enum import StrEnum

from app.dataset.schema import DatasetRow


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
    """A dataset row picked for Side B."""

    row: DatasetRow
    score: float
    explainability_note: str = ""


@dataclass(frozen=True)
class SideBResult:
    intent: Intent
    entries: list[SideBCandidate] = field(default_factory=list)
    reason: SideBReason | None = None
    # Mean `{energy, valence, tempo}` of the Side A tracks that have features.
    profile: dict[str, float] | None = None
    # Side A tracks whose features came from the request or the dataset lookup.
    matched_side_a: int = 0
    # Side A tracks left out of the profile because they have no features.
    # `matched_side_a + ignored_side_a == len(side_a)`, for every reason.
    ignored_side_a: int = 0
    # Tempo of the last Side A track that has features: where smoothing starts.
    last_tempo: float | None = None
