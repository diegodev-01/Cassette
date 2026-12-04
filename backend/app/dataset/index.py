"""Exact-match lookup of dataset rows by normalized (artist, title)."""

import logging
from collections.abc import Iterable
from pathlib import Path

from app.aggregator.dedup import dedup_key
from app.dataset.loader import DatasetError, load_dataset
from app.dataset.schema import DatasetRow

logger = logging.getLogger(__name__)

Key = tuple[str, str]


def _usable(key: Key) -> bool:
    """A key with an empty part (e.g. an artist named "???") would match any
    other all-punctuation name, so it is never indexed or looked up."""
    return bool(key[0]) and bool(key[1])


class FeatureIndex:
    """Maps `dedup_key(artist, title)` to a single dataset row.

    A key shared by two or more rows is ambiguous: lookup returns None for it.
    There is no fuzzy matching.
    """

    def __init__(
        self, rows_by_key: dict[Key, DatasetRow], ambiguous: frozenset[Key] = frozenset()
    ) -> None:
        self._rows = rows_by_key
        self._ambiguous = ambiguous

    @classmethod
    def from_rows(cls, rows: Iterable[DatasetRow]) -> "FeatureIndex":
        found: dict[Key, DatasetRow] = {}
        ambiguous: set[Key] = set()
        for row in rows:
            key = dedup_key(row.artist, row.title)
            if not _usable(key):
                continue
            if key in found or key in ambiguous:
                found.pop(key, None)
                ambiguous.add(key)
            else:
                found[key] = row
        return cls(found, frozenset(ambiguous))

    @classmethod
    def empty(cls) -> "FeatureIndex":
        return cls({})

    def lookup(self, artist: str, title: str) -> DatasetRow | None:
        key = dedup_key(artist, title)
        if not _usable(key):
            return None
        return self._rows.get(key)

    def __len__(self) -> int:
        """Number of unambiguous keys that lookup can resolve."""
        return len(self._rows)


def load_rows_safe(path: Path | None) -> list[DatasetRow]:
    """Load the dataset rows for `path`, or an empty list. Never raises.

    The app must start without a dataset, so every failure is reduced to one
    warning with the file name and error class only.
    """
    if path is None:
        logger.info("DATASET_PATH not set: dataset features disabled")
        return []
    try:
        return load_dataset(path)
    except DatasetError as exc:
        # Messages name the file only.
        logger.warning("dataset not loaded: %s", exc)
    except Exception as exc:  # noqa: BLE001 - a bad dataset must not stop startup
        logger.warning(
            "dataset %s not loaded (%s)", path.name, type(exc).__name__
        )
    return []


def feature_index_from_rows(rows: Iterable[DatasetRow]) -> FeatureIndex:
    """Build the lookup index from already loaded rows."""
    index = FeatureIndex.from_rows(rows)
    logger.info("dataset index ready: %d unambiguous entries", len(index))
    return index


def load_feature_index(path: Path | None) -> FeatureIndex:
    """Build the index for `path`, or an empty one. Never raises."""
    return feature_index_from_rows(load_rows_safe(path))
