"""Merge a hand-made dataset CSV into the generated one.

Run from `backend/`::

    .venv/bin/python -m scripts.merge_dataset \\
        --base local/dataset.csv --extra local/dataset.manual.csv --out local/dataset.csv

The builder (`scripts.build_dataset`) writes `local/dataset.csv` and keeps a
copy of the hand-made file it replaces as `local/dataset.manual.csv`. This
script puts the hand-made rows back into the generated file, so the songs a
person cares about have audio features again.

RULES
-----
* Rows are matched by `dedup_key(artist, title)`, the same key the dataset
  index uses. When a key is in both files, the BASE row wins (the generated
  one) and the extra row is dropped. Each conflict is printed.
* A key that would be ambiguous in the result is dropped, with every row that
  carries it: a key with two rows in the base, or two rows in the extra with
  no base row. The index ignores ambiguous keys anyway, so such rows never
  yield features. Rows with an empty key part are dropped for the same reason.
* A `track_id` that is already taken gets a deterministic new id: the id plus
  `_x2`, `_x3`, and so on. Base rows keep their ids, so the extra row is the one
  renamed. Each rename is printed. (Side B keys results by `dataset_id`, so ids must
  be unique.) Renaming keeps the song, where rejecting would lose it.
* The output has the BASE file's columns, in its order. Extra columns that the
  base does not have are dropped (and listed). Base columns that the extra
  does not have are left empty.
* Extra rows without `feature_source` (no such column, or an empty cell) get
  `MANUAL_FEATURE_SOURCE`, so the file records that these numbers were typed
  by hand. This applies only when the base has that column.
* Rows that fail `DatasetRow` validation are skipped and counted.

SAFETY
------
When `--out` is the same file as `--base`, the base is first copied to
`dataset.generated.csv` next to it. An existing backup is never overwritten.
The merged file is written to a temp file, checked with the dataset loader
(every row valid, every key unambiguous), then renamed over `--out`. If the
check fails, `--out` is left unchanged. `--out` may not be the extra file.
"""

from __future__ import annotations

import argparse
import csv
import sys
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path

from app.aggregator.dedup import dedup_key
from app.dataset import DatasetRow
from scripts.build_dataset import (
    VerificationError,
    copy_without_overwrite,
    validate_row,
    write_csv_atomic,
)

GENERATED_BACKUP_NAME = "dataset.generated.csv"
MANUAL_FEATURE_SOURCE = (
    "tempo:manual;energy:manual;valence:manual;danceability:manual;popularity:manual"
)

# The id column is `track_id` or `dataset_id` (the schema accepts both).
ID_COLUMNS = ("track_id", "dataset_id")
REQUIRED_COLUMNS = ("artist", "title", "energy", "valence", "tempo")
# Cells `validate_row` reads. Missing ones count as empty.
_VALIDATION_COLUMNS = (
    "track_id",
    "artist",
    "title",
    "energy",
    "valence",
    "tempo",
    "danceability",
    "tags",
    "duration_sec",
    "popularity",
)

Key = tuple[str, str]


class MergeError(Exception):
    """The inputs cannot be merged (a file is missing or has the wrong header)."""


@dataclass(frozen=True)
class Entry:
    """One valid CSV row: its cells (all strings), its parsed row and its key."""

    cells: dict[str, str]
    row: DatasetRow
    key: Key


@dataclass(frozen=True)
class CsvFile:
    path: Path
    columns: list[str]
    id_column: str
    entries: list[Entry]
    invalid: int


@dataclass(frozen=True)
class Conflict:
    artist: str
    title: str
    base_id: str
    extra_id: str


@dataclass(frozen=True)
class Rename:
    old_id: str
    new_id: str
    artist: str
    title: str


@dataclass
class MergeResult:
    rows: list[dict[str, str]]
    base_rows: int
    extra_rows: int
    added: int = 0
    conflicts: list[Conflict] = field(default_factory=list)
    ambiguous_keys: int = 0
    unusable_dropped: int = 0
    renamed: list[Rename] = field(default_factory=list)
    invalid_base: int = 0
    invalid_extra: int = 0
    dropped_extra_columns: list[str] = field(default_factory=list)


def _usable(key: Key) -> bool:
    return bool(key[0]) and bool(key[1])


def _id_column(columns: Sequence[str]) -> str | None:
    return next((c for c in ID_COLUMNS if c in columns), None)


def read_csv_file(path: Path) -> CsvFile:
    """Read every row of `path`. Invalid rows are counted, not kept."""
    try:
        with path.open(encoding="utf-8-sig", newline="") as handle:
            reader = csv.DictReader(handle)
            columns = [c for c in (reader.fieldnames or []) if c]
            records = list(reader)
    except (OSError, UnicodeDecodeError, csv.Error) as exc:
        raise MergeError(f"cannot read {path.name} ({type(exc).__name__})") from None
    id_column = _id_column(columns)
    missing = [c for c in REQUIRED_COLUMNS if c not in columns]
    if id_column is None or missing:
        wanted = " or ".join(ID_COLUMNS), *missing
        raise MergeError(f"{path.name} lacks required columns: {', '.join(wanted)}")

    entries: list[Entry] = []
    invalid = 0
    for record in records:
        cells = {c: record.get(c) or "" for c in columns}
        entry = _entry(cells, id_column)
        if entry is None:
            invalid += 1
        else:
            entries.append(entry)
    return CsvFile(path, columns, id_column, entries, invalid)


def _entry(cells: dict[str, str], id_column: str) -> Entry | None:
    """The validated entry for `cells`, or None when the row is invalid."""
    for_validation = dict.fromkeys(_VALIDATION_COLUMNS, "")
    for_validation.update({c: v for c, v in cells.items() if c in _VALIDATION_COLUMNS})
    for_validation["track_id"] = cells[id_column]
    row = validate_row(for_validation)
    if row is None:
        return None
    return Entry(cells, row, dedup_key(row.artist, row.title))


def _in_base_columns(extra: CsvFile, base: CsvFile) -> list[Entry]:
    """Extra entries re-keyed to the base's columns and id column name."""
    has_feature_source = "feature_source" in base.columns
    converted: list[Entry] = []
    for entry in extra.entries:
        cells = {c: entry.cells.get(c, "") for c in base.columns}
        cells[base.id_column] = entry.cells[extra.id_column]
        if has_feature_source and not cells["feature_source"].strip():
            cells["feature_source"] = MANUAL_FEATURE_SOURCE
        converted.append(Entry(cells, entry.row, entry.key))
    return converted


def _group(entries: Sequence[Entry]) -> dict[Key, list[Entry]]:
    groups: dict[Key, list[Entry]] = {}
    for entry in entries:
        groups.setdefault(entry.key, []).append(entry)
    return groups


def merge(base: CsvFile, extra: CsvFile) -> MergeResult:
    """Merge `extra` into `base` by `dedup_key`. The base wins every conflict."""
    result = MergeResult(
        rows=[],
        base_rows=len(base.entries),
        extra_rows=len(extra.entries),
        invalid_base=base.invalid,
        invalid_extra=extra.invalid,
        # An id column under the other name is mapped, not dropped.
        dropped_extra_columns=[
            c for c in extra.columns if c not in base.columns and c != extra.id_column
        ],
    )
    extra_entries = _in_base_columns(extra, base)

    result.unusable_dropped = sum(
        1 for e in (*base.entries, *extra_entries) if not _usable(e.key)
    )
    base_groups = _group([e for e in base.entries if _usable(e.key)])
    extra_groups = _group([e for e in extra_entries if _usable(e.key)])

    ambiguous = {key for key, group in base_groups.items() if len(group) > 1}
    kept: list[Entry] = [
        e for e in base.entries if _usable(e.key) and e.key not in ambiguous
    ]
    added: list[Entry] = []
    for key, group in extra_groups.items():
        if key in ambiguous:
            continue
        if key in base_groups:
            result.conflicts.append(
                Conflict(
                    artist=base_groups[key][0].row.artist,
                    title=base_groups[key][0].row.title,
                    base_id=base_groups[key][0].cells[base.id_column],
                    extra_id=group[0].cells[base.id_column],
                )
            )
        elif len(group) > 1:
            ambiguous.add(key)
        else:
            added.append(group[0])
    result.ambiguous_keys = len(ambiguous)
    result.added = len(added)

    result.rows, result.renamed = _unique_ids([*kept, *added], base.id_column)
    return result


def _unique_ids(
    entries: Sequence[Entry], id_column: str
) -> tuple[list[dict[str, str]], list[Rename]]:
    """Output rows, with later duplicates of an id renamed to `<id>_x<n>`."""
    reserved = {e.cells[id_column] for e in entries}
    seen: set[str] = set()
    rows: list[dict[str, str]] = []
    renamed: list[Rename] = []
    for entry in entries:
        cells = dict(entry.cells)
        old = cells[id_column]
        if old in seen:
            number = 2
            while f"{old}_x{number}" in reserved:
                number += 1
            cells[id_column] = f"{old}_x{number}"
            reserved.add(cells[id_column])
            renamed.append(
                Rename(old, cells[id_column], entry.row.artist, entry.row.title)
            )
        seen.add(cells[id_column])
        rows.append(cells)
    return rows, renamed


def _same_file(a: Path, b: Path) -> bool:
    try:
        return a.resolve() == b.resolve() or (
            a.exists() and b.exists() and a.samefile(b)
        )
    except OSError:
        return False


def format_summary(result: MergeResult, total: int) -> str:
    lines = [
        f"rows in base: {result.base_rows}",
        f"rows in extra: {result.extra_rows}",
        f"rows added: {result.added}",
        f"conflicts kept from base: {len(result.conflicts)}",
        f"ambiguous keys dropped: {result.ambiguous_keys}",
        f"final total: {total}",
    ]
    return "\n".join(lines)


def format_details(result: MergeResult) -> list[str]:
    """Lines for the cases a person may want to check."""
    lines: list[str] = []
    for c in result.conflicts:
        lines.append(
            f'conflict: "{c.artist} - {c.title}": kept base {c.base_id}, '
            f"dropped extra {c.extra_id}"
        )
    for r in result.renamed:
        lines.append(f'renamed id: "{r.artist} - {r.title}": {r.old_id} -> {r.new_id}')
    if result.unusable_dropped:
        lines.append(f"rows dropped for an empty key: {result.unusable_dropped}")
    if result.invalid_base or result.invalid_extra:
        lines.append(
            f"invalid rows skipped: base {result.invalid_base}, extra {result.invalid_extra}"
        )
    if result.dropped_extra_columns:
        lines.append(
            "extra columns not in base, dropped: " + ", ".join(result.dropped_extra_columns)
        )
    return lines


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="python -m scripts.merge_dataset",
        description=(
            "Merge a hand-made dataset CSV into the generated one. "
            "On a key in both files the base row wins."
        ),
    )
    parser.add_argument("--base", type=Path, required=True, help="generated CSV; wins conflicts")
    parser.add_argument("--extra", type=Path, required=True, help="hand-made CSV to add")
    parser.add_argument("--out", type=Path, required=True, help="merged CSV to write")
    return parser.parse_args(argv)


def backup_base(base: Path) -> tuple[Path, bool]:
    """Copy `base` to `dataset.generated.csv` next to it. Never overwrites."""
    backup = base.with_name(GENERATED_BACKUP_NAME)
    return backup, copy_without_overwrite(base, backup)


def run(base_path: Path, extra_path: Path, out: Path) -> int:
    for label, path in (("base", base_path), ("extra", extra_path)):
        if not path.is_file():
            raise MergeError(f"{label} file not found: {path}")
    if _same_file(out, extra_path):
        raise MergeError("--out must not be the extra file")
    base = read_csv_file(base_path)
    result = merge(base, read_csv_file(extra_path))
    if not result.rows:
        raise MergeError("nothing to write: the merge has no rows")

    if _same_file(out, base_path):
        backup, created = backup_base(base_path)
        print(
            f"Backed up base to {backup}"
            if created
            else f"Backup {backup} already exists, kept as is"
        )
    write_csv_atomic(out, result.rows, base.columns)

    for line in format_details(result):
        print(line)
    print(format_summary(result, len(result.rows)))
    print(f"wrote {out}")
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        return run(args.base, args.extra, args.out)
    except (MergeError, VerificationError) as exc:
        print(f"ERROR: {exc}; {args.out} left unchanged", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
