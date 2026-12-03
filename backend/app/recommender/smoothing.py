"""BPM transition smoothing for Side B."""

from collections.abc import Sequence

from app.recommender.models import SideBCandidate

# A transition at or under this tempo gap counts as smooth.
SMOOTH_TRANSITION_BPM = 8.0


def tempo_gap(a: float, b: float) -> float:
    """BPM distance where half and double tempo count as equivalent."""
    return min(abs(a - b), abs(2 * a - b), abs(a - 2 * b))


def smooth_bpm(
    candidates: Sequence[SideBCandidate], start_tempo: float
) -> list[SideBCandidate]:
    """Reorder `candidates` greedily by nearest tempo, starting at `start_tempo`.

    Ties break by score, then `dataset_id`. Only the order changes: the same
    candidates come back.
    """
    remaining = list(candidates)
    ordered: list[SideBCandidate] = []
    current = start_tempo
    while remaining:
        best = min(
            remaining,
            key=lambda c: (tempo_gap(current, c.row.tempo), c.score, c.row.dataset_id),
        )
        remaining.remove(best)
        ordered.append(best)
        current = best.row.tempo
    return ordered
