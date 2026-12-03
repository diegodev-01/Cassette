"""Load the local audio-features dataset from a CSV or JSON file."""

import csv
import json
import logging
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from app.dataset.schema import DatasetRow

logger = logging.getLogger(__name__)

TAG_SEPARATOR = "|"
# CSV cells that mean "no value" for optional numeric columns.
_OPTIONAL_CSV_COLUMNS = ("danceability", "duration_sec", "popularity")
# Cap on row indices listed in the log, to keep the line short.
_MAX_LOGGED_INDICES = 20


class DatasetError(Exception):
    """The dataset file cannot be read at all (as opposed to a bad row)."""


def load_dataset(path: Path | str) -> list[DatasetRow]:
    """Return the valid rows of a `.csv` or `.json` (array of objects) file.

    Invalid rows are skipped one at a time. Only counts and row indices are
    logged, never row content. Raises `DatasetError` for a missing file, an
    unsupported extension, or a file that is not readable as a whole.
    """
    path = Path(path)
    suffix = path.suffix.lower()
    if suffix not in (".csv", ".json"):
        raise DatasetError(
            f"unsupported dataset format {suffix or '(none)'!r} for {path.name}; "
            "use .csv or .json"
        )
    if not path.is_file():
        raise DatasetError(f"dataset file not found: {path.name}")

    try:
        raw_rows = _read_csv(path) if suffix == ".csv" else _read_json(path)
    except OSError as exc:
        raise DatasetError(
            f"cannot read dataset {path.name} ({type(exc).__name__})"
        ) from None
    except (UnicodeDecodeError, csv.Error, json.JSONDecodeError) as exc:
        raise DatasetError(
            f"malformed dataset {path.name} ({type(exc).__name__})"
        ) from None

    rows, skipped = _validate(raw_rows)
    if skipped:
        shown = ", ".join(map(str, skipped[:_MAX_LOGGED_INDICES]))
        more = len(skipped) - _MAX_LOGGED_INDICES
        suffix_note = f" (+{more} more)" if more > 0 else ""
        logger.warning(
            "dataset %s: %d valid, %d skipped (row indices: %s%s)",
            path.name,
            len(rows),
            len(skipped),
            shown,
            suffix_note,
        )
    else:
        logger.info("dataset %s: %d valid, 0 skipped", path.name, len(rows))
    return rows


def _validate(raw_rows: Iterable[Any]) -> tuple[list[DatasetRow], list[int]]:
    rows: list[DatasetRow] = []
    skipped: list[int] = []
    for index, raw in enumerate(raw_rows):
        try:
            rows.append(DatasetRow.model_validate(raw))
        except ValidationError:
            skipped.append(index)
    return rows, skipped


def _read_json(path: Path) -> list[Any]:
    with path.open(encoding="utf-8-sig") as handle:
        data = json.load(handle)
    if not isinstance(data, list):
        raise DatasetError(f"dataset {path.name} must be a JSON array of objects")
    return data


def _read_csv(path: Path) -> list[dict[str, Any]]:
    # `newline=""` is what the csv module expects for quoted multi-line cells.
    with path.open(encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        return [_csv_row(record) for record in reader]


def _csv_row(record: dict[str | None, Any]) -> dict[str, Any]:
    """Map one CSV record to the schema's shape.

    Empty optional cells become None and `tags` is split on `|`. A row with
    fewer cells than the header has None values, which fail validation for
    required columns.
    """
    row: dict[str, Any] = {k: v for k, v in record.items() if isinstance(k, str)}
    for column in _OPTIONAL_CSV_COLUMNS:
        if isinstance(row.get(column), str) and not row[column].strip():
            row[column] = None
    tags = row.get("tags")
    if tags is None:
        row.pop("tags", None)
    else:
        row["tags"] = tags.split(TAG_SEPARATOR) if isinstance(tags, str) else tags
    return row
