"""Exact in-process FAISS index over dataset rows."""

import logging
import math
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence

import faiss
import numpy as np

from app.aggregator.dedup import dedup_key
from app.dataset.heuristics import canonical_genres
from app.dataset.schema import DatasetRow
from app.recommender.credits import credited_artists
from app.recommender.language import Detection, detect_language
from app.recommender.vectors import (
    VECTOR_DIM,
    FeaturePoint,
    Vector,
    mean_danceability,
    mean_point,
    row_vector,
)

logger = logging.getLogger(__name__)


def artist_key(artist: str) -> str:
    """Normalized artist name (same normalization as `dedup_key`).

    A name made only of punctuation normalizes to "", so it falls back to the
    casefolded name and never collides with another such name.
    """
    return dedup_key(artist, "")[0] or artist.casefold()


def credit_keys(artist: str) -> frozenset[str]:
    """Normalized keys of the full credit and of every artist credited in it.

    "Drake feat. Rihanna" gives the keys of "Drake feat. Rihanna", "Drake" and
    "Rihanna". Deep Cut compares these sets, so a track with a Side A artist
    anywhere in its credit is excluded.
    """
    keys = {artist_key(artist)}
    keys.update(artist_key(credit) for credit in credited_artists(artist))
    return frozenset(keys)


def side_a_credit_keys(artists: Iterable[str]) -> frozenset[str]:
    """Union of `credit_keys` over the Side A artist strings."""
    keys: set[str] = set()
    for artist in artists:
        keys |= credit_keys(artist)
    return frozenset(keys)


class VectorIndex:
    """`faiss.IndexFlatL2` over float32 row vectors, plus the row mapping.

    Search is exact, and ties are broken by `dataset_id`, so results are
    deterministic. Distances are true L2 (FAISS reports squared L2).

    The per-row `dedup_key`, the normalized artist key, the canonical genres,
    the artist row counts, the per-artist mean features and genres, the detected
    language and the dataset centroid are computed once
    here, so the engine does not repeat them on every request. Rows are immutable and shared across requests.
    """

    def __init__(
        self, rows: Sequence[DatasetRow], default_danceability: float
    ) -> None:
        self._rows = tuple(rows)
        self._default_danceability = default_danceability
        self._dedup_keys = tuple(dedup_key(r.artist, r.title) for r in self._rows)
        self._artist_keys = tuple(artist_key(r.artist) for r in self._rows)
        self._credit_keys = tuple(credit_keys(r.artist) for r in self._rows)
        self._artist_counts = Counter(self._artist_keys)
        self._max_artist_count = max(self._artist_counts.values(), default=1)
        # Mean features per artist and over the whole dataset, for estimating
        # Side A tracks that are not in the dataset.
        rows_by_artist: dict[str, list[DatasetRow]] = defaultdict(list)
        for key, row in zip(self._artist_keys, self._rows, strict=True):
            rows_by_artist[key].append(row)
        self._artist_points: dict[str, FeaturePoint] = {}
        for key, group in rows_by_artist.items():
            point = mean_point(group, default_danceability)
            if point is not None:
                self._artist_points[key] = point
        self._centroid = mean_point(self._rows, default_danceability)
        # Canonical genres per row, and per artist (the union over its rows).
        self._row_genres = tuple(
            frozenset(canonical_genres(r.tags)) for r in self._rows
        )
        artist_genres: dict[str, set[str]] = defaultdict(set)
        for key, genres in zip(self._artist_keys, self._row_genres, strict=True):
            artist_genres[key].update(genres)
        self._artist_genres = {
            key: frozenset(genres) for key, genres in artist_genres.items()
        }
        # Detected language per row (see `app.recommender.language`).
        self._row_languages = tuple(
            detect_language(r.title, r.artist, r.tags) for r in self._rows
        )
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

    @property
    def max_artist_count(self) -> int:
        """Row count of the most prolific artist (1 for an empty index)."""
        return self._max_artist_count

    @property
    def centroid(self) -> FeaturePoint | None:
        """Mean features of all rows, or None for an empty index."""
        return self._centroid

    def artist_point(self, key: str) -> FeaturePoint | None:
        """Mean features of the rows whose normalized artist key is `key`."""
        return self._artist_points.get(key)

    def artist_genres(self, key: str) -> frozenset[str]:
        """Union of the canonical genres of the rows by the artist `key`."""
        return self._artist_genres.get(key, frozenset())

    def genres_at(self, position: int) -> frozenset[str]:
        """Canonical genres of the row at `position`."""
        return self._row_genres[position]

    def language_at(self, position: int) -> Detection:
        """Detected language of the row at `position` (title, artist and tags)."""
        return self._row_languages[position]

    def dedup_key_at(self, position: int) -> tuple[str, str]:
        """`dedup_key(artist, title)` of the row at `position`."""
        return self._dedup_keys[position]

    def artist_key_at(self, position: int) -> str:
        """Normalized artist key of the row at `position`."""
        return self._artist_keys[position]

    def credit_keys_at(self, position: int) -> frozenset[str]:
        """Keys of the full credit and every credited artist of the row at `position`."""
        return self._credit_keys[position]

    def artist_count(self, key: str) -> int:
        """Number of rows whose normalized artist key is `key`."""
        return self._artist_counts[key]

    def __len__(self) -> int:
        return len(self._rows)

    def search(self, vector: Vector, k: int) -> list[tuple[DatasetRow, float]]:
        """The `k` nearest rows as (row, L2 distance), nearest first.

        Returns fewer than `k` when the index is smaller, and `[]` for an
        empty index or `k <= 0`.
        """
        return [
            (self._rows[position], distance)
            for position, distance in self.search_positions(vector, k)
        ]

    def search_positions(self, vector: Vector, k: int) -> list[tuple[int, float]]:
        """Like `search`, but as (row position in `rows`, L2 distance)."""
        total = len(self._rows)
        if total == 0 or k <= 0:
            return []
        query = np.ascontiguousarray(vector, dtype=np.float32).reshape(1, VECTOR_DIM)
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
        return [(i, math.sqrt(max(d, 0.0))) for d, i in hits[:k]]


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
