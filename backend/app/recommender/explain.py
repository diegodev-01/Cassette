"""Deterministic explainability notes for Side B entries.

Notes mention values and genre names only: no source names and no URLs. They
state only what the engine guarantees. A genre claim comes from `GenreMatch`
(see `app.recommender.genres`), whose `genre` is always one of the candidate's
own genres. Without a match (the Side A has no genre information) the notes
use the plain templates.
"""

from app.dataset.schema import DatasetRow
from app.recommender.genres import Bucket, GenreMatch
from app.recommender.models import Intent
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


def explain(
    intent: Intent,
    row: DatasetRow,
    profile: dict[str, float],
    previous_tempo: float | None = None,
    match: GenreMatch | None = None,
) -> str:
    """The note for `row`, relative to the Side A `profile`.

    `previous_tempo` is the tempo of the preceding Side B track, or None for
    the first one. `match` is the candidate's `SideBCandidate.match`: None means
    the Side A has no genre information, and the plain templates apply.
    """
    if intent is Intent.SAME_VIBE:
        note = _same_vibe(row, profile, match)
    elif intent is Intent.DEEP_CUT_DISCOVERY:
        note = _deep_cut(row, match)
    else:
        note = _plot_twist(row, profile, match)
    if (
        previous_tempo is not None
        and tempo_gap(previous_tempo, row.tempo) <= SMOOTH_TRANSITION_BPM
    ):
        note += (
            f" Smooth transition from {previous_tempo:.0f} to {row.tempo:.0f} BPM."
        )
    return note
