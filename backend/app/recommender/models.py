"""Internal Side B engine types. They are not the public API contract."""

from dataclasses import dataclass, field
from enum import StrEnum

from app.dataset.schema import DatasetRow
from app.recommender.genres import GenreMatch, GenreProfile


class Intent(StrEnum):
    SAME_VIBE = "SAME_VIBE"
    DEEP_CUT_DISCOVERY = "DEEP_CUT_DISCOVERY"
    PLOT_TWIST = "PLOT_TWIST"


class Origin(StrEnum):
    """Where a Side B entry came from. The values are the API `origin` strings."""

    CATALOG = "catalog"
    DISCOVERY = "discovery"


@dataclass(frozen=True)
class DiscoveryInfo:
    """What the note of a discovery pick may say.

    * `artist`: the Side A artist the pick comes from (None for Plot Twist,
      whose picks come from a genre chart).
    * `related`: the track is by an artist related to `artist`, not by `artist`.
    * `genre`: the main canonical genre of `inferred_genres`, or for Plot Twist
      the chart's genre. None when there is none.
    * `inferred_genres`: the genres the track inherited from its source
      context (see design.md "Side B Engine > Discovery picks"). They are not
      the track's own tags, which a catalog track does not have.
    * `tier`: the cascade tier that supplied the mood: `exact`, `artist`,
      `genre` or `default`.
    * `lesser_heard`: Deep Cut only. The track's rank is below the median rank
      of its pool.
    """

    intent: Intent
    artist: str | None = None
    related: bool = False
    genre: str | None = None
    inferred_genres: frozenset[str] = frozenset()
    tier: str = "genre"
    lesser_heard: bool = False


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

    A discovery pick (`origin` is `discovery`) has no dataset row. `row` is a
    stand-in built from its estimated features, so smoothing and the notes can
    treat both kinds alike. `discovery` carries what its note may say, and
    `tempo_estimated` says whether `row.tempo` is an estimate.
    """

    row: DatasetRow
    score: float
    explainability_note: str = ""
    match: GenreMatch | None = None
    origin: Origin = Origin.CATALOG
    discovery: DiscoveryInfo | None = None
    tempo_estimated: bool = False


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
