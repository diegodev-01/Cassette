"""Deterministic explainability notes for Side B entries.

Notes mention values and genre names only: no source names and no URLs. They
state only what the engine guarantees. A genre claim comes from `GenreMatch`
(see `app.recommender.genres`), whose `genre` is always one of the candidate's
own genres. Without a match (the Side A has no genre information) the notes
use the plain templates.
"""

from app.dataset.schema import DatasetRow
from app.recommender.genres import Bucket, GenreMatch
from app.recommender.models import DiscoveryInfo, Intent
from app.recommender.smoothing import SMOOTH_TRANSITION_BPM, tempo_gap


def _same_vibe(row: DatasetRow, profile: dict[str, float], match: GenreMatch | None) -> str:
    values = (
        f"energy {row.energy:.2f} and valence {row.valence:.2f} "
        f"match ({profile['energy']:.2f} / {profile['valence']:.2f}) "
        f"at {row.tempo:.0f} BPM."
    )
    if match is not None and match.bucket is Bucket.SAME and match.genre:
        return f"Same Vibe: {match.genre} like your Side A — {values}"
    if (
        match is not None
        and match.bucket is Bucket.RELATED
        and match.genre
        and match.side_a_genre
    ):
        return (
            f"Same Vibe: {match.genre}, close to your Side A's "
            f"{match.side_a_genre} — {values}"
        )
    if match is not None and match.bucket is Bucket.OTHER and match.side_a_genre:
        return (
            "Same Vibe: closest mood in the catalog "
            f"(no {match.side_a_genre} tracks left) — {values}"
        )
    return (
        f"Same Vibe: energy {row.energy:.2f} and valence {row.valence:.2f} "
        f"match your Side A ({profile['energy']:.2f} / {profile['valence']:.2f}) "
        f"at {row.tempo:.0f} BPM."
    )


def _deep_cut(row: DatasetRow, match: GenreMatch | None) -> str:
    popularity = f" (popularity {row.popularity})" if row.popularity is not None else ""
    if match is not None and match.bucket is Bucket.SAME and match.genre:
        return f"Deep Cut: {match.genre} from an artist not on your Side A{popularity}."
    if (
        match is not None
        and match.bucket is Bucket.RELATED
        and match.genre
        and match.side_a_genre
    ):
        return (
            f"Deep Cut: {match.genre}, close to your Side A's {match.side_a_genre}, "
            f"from an artist not on it{popularity}."
        )
    if match is not None and match.bucket is Bucket.OTHER and match.side_a_genre:
        return (
            f"Deep Cut: similar mood to your Side A (no {match.side_a_genre} "
            f"tracks left) from an artist not on it{popularity}."
        )
    return f"Deep Cut: similar mood to your Side A from an artist not on it{popularity}."


def _plot_twist(row: DatasetRow, profile: dict[str, float], match: GenreMatch | None) -> str:
    flip = f"flips the mood from valence {profile['valence']:.2f} to {row.valence:.2f}."
    if match is not None and match.genre and match.side_a_genre:
        if match.genre == match.side_a_genre:
            return f"Plot Twist: stays in {match.genre} but {flip}"
        return (
            f"Plot Twist: jumps from {match.side_a_genre} to {match.genre} — "
            f"keeps the energy ({row.energy:.2f}) but {flip}"
        )
    return f"Plot Twist: keeps the energy ({row.energy:.2f}) but {flip}"


def _transition(
    previous_tempo: float | None, tempo: float, estimated: bool
) -> str:
    """The BPM transition sentence (with a leading space), or "" when not smooth.

    `estimated` marks a transition where either tempo is an estimate.
    """
    if previous_tempo is None or tempo_gap(previous_tempo, tempo) > SMOOTH_TRANSITION_BPM:
        return ""
    suffix = " (estimated)" if estimated else ""
    return f" Smooth transition from {previous_tempo:.0f} to {tempo:.0f} BPM{suffix}."


def explain(
    intent: Intent,
    row: DatasetRow,
    profile: dict[str, float],
    previous_tempo: float | None = None,
    match: GenreMatch | None = None,
    tempo_estimated: bool = False,
) -> str:
    """The note for `row`, relative to the Side A `profile`.

    `previous_tempo` is the tempo of the preceding Side B track, or None for
    the first one. `match` is the candidate's `SideBCandidate.match`: None means
    the Side A has no genre information, and the plain templates apply.
    `tempo_estimated` marks a transition where either tempo is an estimate.
    """
    if intent is Intent.SAME_VIBE:
        note = _same_vibe(row, profile, match)
    elif intent is Intent.DEEP_CUT_DISCOVERY:
        note = _deep_cut(row, match)
    else:
        note = _plot_twist(row, profile, match)
    return note + _transition(previous_tempo, row.tempo, tempo_estimated)


# --- discovery picks -------------------------------------------------------

_FRESH = "Fresh pick: "
_OUTSIDE = "found outside our mood catalog."


def _plot_twist_mood(tier: str) -> str:
    """How the note says where the mood came from, by cascade tier."""
    if tier == "exact":
        return ""
    if tier == "genre":
        return " (mood estimated from genre)"
    return " (mood estimated)"


def explain_discovery(
    info: DiscoveryInfo,
    row: DatasetRow,
    previous_tempo: float | None = None,
    tempo_estimated: bool = False,
) -> str:
    """The note for a discovery pick.

    Every note starts with "Fresh pick: " and names no source and no URL. The
    artist is the Side A artist the pick comes from, never the pick's own.
    `row` is the pick's stand-in row, which supplies the tempo.
    """
    artist = info.artist or "your Side A"
    if info.intent is Intent.SAME_VIBE:
        if info.related:
            genre = f" ({info.genre})" if info.genre else ""
            body = f"from an artist related to {artist}{genre}, {_OUTSIDE}"
        else:
            body = f"more from {artist}, {_OUTSIDE}"
    elif info.intent is Intent.DEEP_CUT_DISCOVERY:
        heard = "lesser-heard " if info.lesser_heard else ""
        body = f"a {heard}track from an artist related to {artist}, {_OUTSIDE}"
    else:
        genre = f"{info.genre} " if info.genre else ""
        body = (
            f"a {genre}chart track to flip the mood"
            f"{_plot_twist_mood(info.tier)}, {_OUTSIDE}"
        )
    return _FRESH + body + _transition(previous_tempo, row.tempo, tempo_estimated)
