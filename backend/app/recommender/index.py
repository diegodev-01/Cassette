"""Exact in-process FAISS index over dataset rows."""

import logging
import math
from collections.abc import Iterable, Sequence

import faiss
import numpy as np

from app.dataset.schema import DatasetRow
from app.recommender.vectors import (
    VECTOR_DIM,
    Vector,
    mean_danceability,
    row_vector,
)

logger = logging.getLogger(__name__)


class VectorIndex:
    """`faiss.IndexFlatL2` over float32 row vectors, plus the row mapping.

    Search is exact, and ties are broken by `dataset_id`, so results are
    deterministic. Distances are true L2 (FAISS reports squared L2).
    """

    def __init__(
        self, rows: Sequence[DatasetRow], default_danceability: float
    ) -> None:
        self._rows = tuple(rows)
        self._default_danceability = default_danceability
        self._index = faiss.IndexFlatL2(VECTOR_DIM)
        if self._rows:
            matrix = np.stack(
                [row_vector(row, default_danceability) for row in self._rows]
            )
            self._index.add(matrix)

    @classmethod
    def from_rows(cls, rows: Iterable[DatasetRow]) -> "VectorIndex":
        rows = list(rows)
        return cls(rows, mean_danceability(rows))

    @property
    def rows(self) -> tuple[DatasetRow, ...]:
        return self._rows

    @property
    def default_danceability(self) -> float:
        """Value imputed for a missing danceability (dataset mean, or 0.5)."""
        return self._default_danceability

    def __len__(self) -> int:
        return len(self._rows)

    def search(self, vector: Vector, k: int) -> list[tuple[DatasetRow, float]]:
        """The `k` nearest rows as (row, L2 distance), nearest first.

        Returns fewer than `k` when the index is smaller, and `[]` for an
        empty index or `k <= 0`.
        """
        total = len(self._rows)
        if total == 0 or k <= 0:
            return []
        query = np.asarray(vector, dtype=np.float32).reshape(1, VECTOR_DIM)
        k = min(k, total)

        # Fetch more until the last hit is strictly farther than the k-th, so
        # every row tied with the k-th is in the pool before the id tie-break.
        fetch = k
        while True:
            squared, ids = self._index.search(query, fetch)
            hits = [
                (float(d), int(i)) for d, i in zip(squared[0], ids[0]) if i >= 0
            ]
            if (
                fetch >= total
                or (len(hits) > k and hits[-1][0] > hits[k - 1][0])
            ):
                break
            fetch = min(total, fetch * 2)

        hits.sort(key=lambda hit: (hit[0], self._rows[hit[1]].dataset_id))
        return [
            (self._rows[i], math.sqrt(max(d, 0.0))) for d, i in hits[:k]
        ]


def build_vector_index(rows: Sequence[DatasetRow]) -> VectorIndex | None:
    """Index for `rows`, or None when there are none. Never raises.

    The app must start without a dataset, so a failure is reduced to one
    warning with the error class only.
    """
    if not rows:
        return None
    try:
        index = VectorIndex.from_rows(rows)
    except Exception as exc:  # noqa: BLE001 - must not stop startup
        logger.warning("vector index not built (%s)", type(exc).__name__)
        return None
    logger.info("vector index ready: %d rows", len(index))
    return index
