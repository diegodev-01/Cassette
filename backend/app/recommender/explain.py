"""Deterministic explainability notes for Side B entries.

Notes mention values only: no source names and no URLs.
"""

from app.dataset.schema import DatasetRow
from app.recommender.models import Intent
from app.recommender.smoothing import SMOOTH_TRANSITION_BPM, tempo_gap


def explain(
    intent: Intent,
    row: DatasetRow,
    profile: dict[str, float],
    previous_tempo: float | None = None,
) -> str:
    """The note for `row`, relative to the Side A `profile`.

    `previous_tempo` is the tempo of the preceding Side B track, or None for
    the first one.
    """
    if intent is Intent.SAME_VIBE:
        note = (
            f"Same Vibe: energy {row.energy:.2f} and valence {row.valence:.2f} "
            f"match your Side A ({profile['energy']:.2f} / {profile['valence']:.2f}) "
            f"at {row.tempo:.0f} BPM."
        )
    elif intent is Intent.DEEP_CUT_DISCOVERY:
        popularity = (
            f" (popularity {row.popularity})" if row.popularity is not None else ""
        )
        note = (
            "Deep Cut: similar mood to your Side A from an artist not on it"
            f"{popularity}."
        )
    else:
        note = (
            f"Plot Twist: keeps the energy ({row.energy:.2f}) but flips the mood "
            f"from valence {profile['valence']:.2f} to {row.valence:.2f}."
        )
    if (
        previous_tempo is not None
        and tempo_gap(previous_tempo, row.tempo) <= SMOOTH_TRANSITION_BPM
    ):
        note += (
            f" Smooth transition from {previous_tempo:.0f} to {row.tempo:.0f} BPM."
        )
    return note
