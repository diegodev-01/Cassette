"""Feature vectors used for Side B similarity (see design.md "Side B Engine")."""

from collections.abc import Iterable

import numpy as np
import numpy.typing as npt

from app.dataset.schema import DatasetRow

VECTOR_DIM = 4
FALLBACK_DANCEABILITY = 0.5

_TEMPO_MIN = 60.0
_TEMPO_SPAN = 140.0

Vector = npt.NDArray[np.float32]


def tempo_norm(tempo: float) -> float:
    """Map BPM to [0, 1]: 60 BPM or less is 0, 200 BPM or more is 1."""
    return min(1.0, max(0.0, (tempo - _TEMPO_MIN) / _TEMPO_SPAN))


def mean_danceability(rows: Iterable[DatasetRow]) -> float:
    """Mean `danceability` over the rows that have it, or 0.5 when none does."""
    values = [row.danceability for row in rows if row.danceability is not None]
    if not values:
        return FALLBACK_DANCEABILITY
    return float(sum(values) / len(values))


def make_vector(
    energy: float, valence: float, tempo: float, danceability: float
) -> Vector:
    """`[energy, valence, tempo_norm, danceability]` as float32."""
    return np.array(
        [energy, valence, tempo_norm(tempo), danceability], dtype=np.float32
    )


def row_vector(row: DatasetRow, default_danceability: float) -> Vector:
    """Vector of a dataset row. A missing danceability uses the default."""
    danceability = (
        row.danceability if row.danceability is not None else default_danceability
    )
    return make_vector(row.energy, row.valence, row.tempo, danceability)
