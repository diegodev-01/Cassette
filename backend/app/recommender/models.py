"""Internal Side B engine types. They are not the public API contract."""

from dataclasses import dataclass, field
from enum import StrEnum

from app.dataset.schema import DatasetRow
from app.recommender.genres import GenreMatch, GenreProfile
from app.recommender.vectors import Vector


class Intent(StrEnum):
    SAME_VIBE = "SAME_VIBE"
    DEEP_CUT_DISCOVERY = "DEEP_CUT_DISCOVERY"
    PLOT_TWIST = "PLOT_TWIST"


class Origin(StrEnum):
    """Where a Side B entry came from. The values are the API `origin` strings.

    `live`: a track found through an external catalog lookup (Deezer, Audius,
    iTunes) for this request. `catalog`: a row of the mood dataset, resolved to
    a playable track.
    """

    LIVE = "live"
    CATALOG = "catalog"


class FallbackReason(StrEnum):
    """Why the catalog filled part or all of Side B. The values are the API strings.

    * `none`: the live tracks filled the side (or nothing was attempted because
      there is no profile to score with).
    * `too_few_live`: live tracks filled less than `side_b_live_min_fill`.
    * `live_timeout`: live lookups timed out and nothing live could be used.
    * `live_rate_limited`: a source answered 429 or a quota error and nothing
      live could be used.
    * `live_error`: the live path failed (an exception, or only failed lookups).
    * `live_disabled`: live discovery is switched off or has no provider.

    Without a dataset (live-only) the same values say why live did not fill the
    side, but nothing fills in after it.
    """

    NONE = "none"
    TOO_FEW_LIVE = "too_few_live"
    LIVE_TIMEOUT = "live_timeout"
    LIVE_RATE_LIMITED = "live_rate_limited"
    LIVE_ERROR = "live_error"
    LIVE_DISABLED = "live_disabled"


class ReplaceReason(StrEnum):
    """Why `POST /recommend-side-b/replace` gave no entry. The value is the API string."""

    NO_REPLACEMENT = "no_replacement"


class Context(StrEnum):
    """Where a live pick was found, which decides how its note reads."""

    # By an artist related to a Side A artist.
    RELATED = "related"
    # By a Side A artist.
    OWN = "own"
    # From a genre chart or trending list (Same Vibe and Deep Cut).
    GENRE = "genre"
    # From the chart of a contrasting genre (Plot Twist).
    CONTRAST = "contrast"


@dataclass(frozen=True)
class LiveInfo:
    """What the note of a live pick may say.

    * `context`: where the pick was found.
    * `artist`: the Side A artist the pick comes from (None for genre contexts).
    * `genre`: the main canonical genre of the pick: the chart genre, or the
      heaviest in the Side A profile among `inferred_genres`. None when none.
    * `side_a_genre`: the top genre of the Side A profile (Plot Twist notes).
    * `inferred_genres`: the genres the track inherited from its source
      context (see design.md "Side B Engine"). They are not the track's own
      tags, which a catalog track may not have.
    * `tier`: the cascade tier that supplied the mood: `exact`, `artist`,
      `genre` or `default`.
    * `lesser_heard`: Deep Cut only. The track's popularity is below the median
      of its pool.
    """

    intent: Intent
    context: Context = Context.GENRE
    artist: str | None = None
    genre: str | None = None
    side_a_genre: str | None = None
    inferred_genres: frozenset[str] = frozenset()
    tier: str = "genre"
    lesser_heard: bool = False


class SideBReason(StrEnum):
    """Why a Side B result is empty. The values are the API `reason` strings.

    `DATASET_UNAVAILABLE` is reserved: the backend no longer returns it, because
    Side B runs live-only without a dataset. The value stays for compatibility
    with clients that still know it.
    """

    INSUFFICIENT_AUDIO_FEATURES = "insufficient_audio_features"
    DATASET_UNAVAILABLE = "dataset_unavailable"
    NO_CANDIDATES = "no_candidates"
    NO_PLAYABLE_MATCHES = "no_playable_matches"


@dataclass(frozen=True)
class SideBCandidate:
    """A dataset row picked for Side B.

    `match` is the genre information the notes use: its bucket and the genre it
    shares or relates to. None when the Side A has no genre information.

    A live pick (`origin` is `live`) has no dataset row. `row` is a stand-in
    built from its estimated features, so smoothing and the notes can treat
    both kinds alike. `live` carries what its note may say, and
    `tempo_estimated` says whether `row.tempo` is an estimate.
    """

    row: DatasetRow
    score: float
    explainability_note: str = ""
    match: GenreMatch | None = None
    origin: Origin = Origin.CATALOG
    live: LiveInfo | None = None
    tempo_estimated: bool = False
    # Detected language (`app.recommender.language`), None when unknown.
    language: str | None = None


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
    # The vector candidates are scored against for this intent: the profile
    # vector, or for Plot Twist the profile with the valence flipped. Live
    # tracks use it to get the same distance the dataset rows get.
    # Not compared: numpy arrays have no truth value.
    query_vector: Vector | None = field(default=None, compare=False)
    # Candidates of the `out` language tier, selected the same way as `entries`.
    # They are only used when the side would stay below the minimum fill.
    # Always empty without a restricted language pool.
    reserve: list[SideBCandidate] = field(default_factory=list)


@dataclass(frozen=True)
class SideBTelemetry:
    """What a Side B request already computed that anonymous telemetry reports.

    Built by `build_side_b_with_telemetry` from values it has in hand, never
    recomputed. The rest of a telemetry event (counts, mixes, fallback reason,
    tracks) comes from the response itself. Raw values: rounding and the
    privacy filter belong to `app.telemetry.events`.

    * `languages`: the requested pool as `LanguagePool.label()` (`any` or codes).
    * `genres`: the heaviest canonical genres of the Side A as (genre, weight),
      at most 3. Empty without genre information.
    * `profile`: the Side A mood `{energy, valence, tempo}`, or None.
    * `catalog`: whether the dataset was available (False: live-only). Reported
      as `cat` (`1` or `0`).
    """

    intent: Intent
    languages: str
    genres: tuple[tuple[str, float], ...] = ()
    profile: dict[str, float] | None = None
    catalog: bool = True
