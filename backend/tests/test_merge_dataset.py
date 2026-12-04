"""Tests for `scripts/merge_dataset.py`. Files live in `tmp_path`."""

import csv
from pathlib import Path

import pytest

from app.dataset import FeatureIndex, load_dataset
from scripts import build_dataset as bd
from scripts import merge_dataset as md

GENERATED_FS = "tempo:deezer_bpm;energy:heuristic;valence:heuristic;danceability:heuristic;popularity:deezer_rank;model:heuristic_v1"
BASE_COLUMNS = list(bd.CSV_COLUMNS)
EXTRA_COLUMNS = [c for c in BASE_COLUMNS if c != "feature_source"]


def row(track_id: str, artist: str, title: str, **overrides: str) -> dict[str, str]:
    cells = {
        "track_id": track_id,
        "artist": artist,
        "title": title,
        "energy": "0.5",
        "valence": "0.5",
        "tempo": "120",
        "danceability": "0.5",
        "tags": "rock",
        "duration_sec": "200",
        "popularity": "50",
        "feature_source": GENERATED_FS,
    }
    cells.update(overrides)
    return cells


def write_csv(path: Path, rows: list[dict[str, str]], columns: list[str]) -> Path:
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=columns, extrasaction="ignore", lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    return path


def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle))


def merge_files(tmp_path: Path, base_rows, extra_rows, *, base_columns=None, extra_columns=None):
    base = write_csv(tmp_path / "dataset.csv", base_rows, base_columns or BASE_COLUMNS)
    extra = write_csv(tmp_path / "dataset.manual.csv", extra_rows, extra_columns or EXTRA_COLUMNS)
    return base, extra


def run_merge(base: Path, extra: Path, out: Path | None = None) -> int:
    return md.main(["--base", str(base), "--extra", str(extra), "--out", str(out or base)])


# --- the merge -----------------------------------------------------------------


def test_adds_extra_rows_after_the_base_rows_in_the_base_columns(tmp_path, capsys):
    base, extra = merge_files(
        tmp_path,
        [row("dz1", "Alpha", "One"), row("dz2", "Beta", "Two")],
        [row("m1", "Gamma", "Three"), row("m2", "Delta", "Four")],
    )
    out = tmp_path / "merged.csv"
    assert run_merge(base, extra, out) == 0

    merged = read_csv(out)
    assert [r["track_id"] for r in merged] == ["dz1", "dz2", "m1", "m2"]
    assert list(merged[0]) == BASE_COLUMNS
    assert [r["artist"] for r in merged[2:]] == ["Gamma", "Delta"]
    assert merged[2]["energy"] == "0.5" and merged[2]["tags"] == "rock"
    # The base file is not touched when --out is a different file.
    assert [r["track_id"] for r in read_csv(base)] == ["dz1", "dz2"]

    text = capsys.readouterr().out
    for line in (
        "rows in base: 2",
        "rows in extra: 2",
        "rows added: 2",
        "conflicts kept from base: 0",
        "ambiguous keys dropped: 0",
        "final total: 4",
    ):
        assert line in text.splitlines()


def test_output_loads_cleanly_with_every_key_unambiguous(tmp_path):
    base, extra = merge_files(
        tmp_path,
        [row(f"dz{i}", f"Artist {i}", f"Song {i}") for i in range(5)],
        [row(f"m{i}", f"Other {i}", f"Tune {i}") for i in range(3)],
    )
    assert run_merge(base, extra) == 0
    loaded = load_dataset(base)
    assert len(loaded) == 8
    assert len(FeatureIndex.from_rows(loaded)) == 8
    assert [p.name for p in tmp_path.iterdir() if p.name.startswith(".")] == []  # no temp left


def test_merging_twice_gives_the_same_file(tmp_path, capsys):
    base, extra = merge_files(
        tmp_path, [row("dz1", "Alpha", "One")], [row("m1", "Gamma", "Three")]
    )
    out = tmp_path / "merged.csv"
    assert run_merge(base, extra, out) == 0
    first = out.read_bytes()
    assert run_merge(out, extra, out) == 0
    assert out.read_bytes() == first
    assert "rows added: 0" in capsys.readouterr().out
    assert run_merge(base, extra, out) == 0
    assert out.read_bytes() == first


# --- conflicts -----------------------------------------------------------------


def test_the_base_row_wins_a_conflict_and_the_conflict_is_printed(tmp_path, capsys):
    base, extra = merge_files(
        tmp_path,
        [row("dz1", "The Strokes", "Last Nite", energy="0.9", tempo="104")],
        [
            # Same key: casing, punctuation and a remaster suffix do not matter.
            row("m1", "the strokes", "Last Nite - 2001 Remaster", energy="0.1", tempo="60"),
            row("m2", "Gamma", "Three"),
        ],
    )
    out = tmp_path / "merged.csv"
    assert run_merge(base, extra, out) == 0

    merged = read_csv(out)
    assert [r["track_id"] for r in merged] == ["dz1", "m2"]
    assert merged[0]["energy"] == "0.9" and merged[0]["tempo"] == "104"
    text = capsys.readouterr().out
    assert 'conflict: "The Strokes - Last Nite": kept base dz1, dropped extra m1' in text
    assert "conflicts kept from base: 1" in text
    assert "rows added: 1" in text
    assert "final total: 2" in text


# --- feature_source -------------------------------------------------------------


def test_extra_rows_get_the_manual_feature_source_when_the_column_is_missing(tmp_path):
    base, extra = merge_files(
        tmp_path, [row("dz1", "Alpha", "One")], [row("m1", "Gamma", "Three")]
    )
    assert "feature_source" not in read_csv(extra)[0]
    assert run_merge(base, extra) == 0
    merged = {r["track_id"]: r for r in read_csv(base)}
    assert merged["m1"]["feature_source"] == (
        "tempo:manual;energy:manual;valence:manual;danceability:manual;popularity:manual"
    )
    assert merged["dz1"]["feature_source"] == GENERATED_FS


def test_an_extra_feature_source_is_kept_and_a_blank_one_is_filled(tmp_path):
    base, extra = merge_files(
        tmp_path,
        [row("dz1", "Alpha", "One")],
        [
            row("m1", "Gamma", "Three", feature_source="tempo:measured"),
            row("m2", "Delta", "Four", feature_source=""),
        ],
        extra_columns=BASE_COLUMNS,
    )
    assert run_merge(base, extra) == 0
    merged = {r["track_id"]: r["feature_source"] for r in read_csv(base)}
    assert merged["m1"] == "tempo:measured"
    assert merged["m2"] == md.MANUAL_FEATURE_SOURCE


def test_columns_follow_the_base_extra_columns_are_dropped_and_missing_ones_stay_empty(
    tmp_path, capsys
):
    base_columns = ["track_id", "artist", "title", "energy", "valence", "tempo", "popularity"]
    base, extra = merge_files(
        tmp_path,
        [row("dz1", "Alpha", "One")],
        [row("m1", "Gamma", "Three", mood="calm")],
        base_columns=base_columns,
        extra_columns=[*EXTRA_COLUMNS, "mood"],
    )
    assert run_merge(base, extra) == 0
    merged = read_csv(base)
    assert list(merged[0]) == base_columns
    assert merged[1]["popularity"] == "50"
    text = capsys.readouterr().out
    assert "extra columns not in base, dropped: danceability, tags, duration_sec, mood" in text
    # Danceability, tags and duration are not in this base, so the loader sees None.
    assert len(load_dataset(base)) == 2


def test_an_extra_file_may_name_its_id_column_dataset_id(tmp_path):
    columns = ["dataset_id", *[c for c in EXTRA_COLUMNS if c != "track_id"]]
    cells = row("m1", "Gamma", "Three")
    cells["dataset_id"] = cells.pop("track_id")
    base, extra = merge_files(
        tmp_path, [row("dz1", "Alpha", "One")], [cells], extra_columns=columns
    )
    assert run_merge(base, extra) == 0
    assert [r["track_id"] for r in read_csv(base)] == ["dz1", "m1"]


# --- ambiguity ---------------------------------------------------------------------


def test_a_key_that_is_ambiguous_in_the_extra_is_dropped_with_all_its_rows(tmp_path, capsys):
    base, extra = merge_files(
        tmp_path,
        [row("dz1", "Alpha", "One")],
        [
            row("m1", "Marble Echo", "Paper Moons"),
            row("m2", "marble echo", "Paper Moons (feat. X)"),
            row("m3", "Gamma", "Three"),
        ],
    )
    assert run_merge(base, extra) == 0
    assert [r["track_id"] for r in read_csv(base)] == ["dz1", "m3"]
    text = capsys.readouterr().out
    assert "ambiguous keys dropped: 1" in text
    assert "rows added: 1" in text
    assert len(FeatureIndex.from_rows(load_dataset(base))) == 2


def test_a_key_that_is_ambiguous_in_the_base_is_dropped_even_if_the_extra_has_it(
    tmp_path, capsys
):
    base, extra = merge_files(
        tmp_path,
        [
            row("dz1", "Alpha", "One"),
            row("dz2", "Twin", "Song"),
            row("dz3", "TWIN", "Song"),
        ],
        [row("m1", "Twin", "Song"), row("m2", "Gamma", "Three")],
    )
    assert run_merge(base, extra) == 0
    assert [r["track_id"] for r in read_csv(base)] == ["dz1", "m2"]
    text = capsys.readouterr().out
    assert "ambiguous keys dropped: 1" in text
    assert "conflicts kept from base: 0" in text


def test_a_base_row_and_two_extra_rows_with_one_key_is_a_conflict_not_an_ambiguity(
    tmp_path, capsys
):
    base, extra = merge_files(
        tmp_path,
        [row("dz1", "Twin", "Song")],
        [row("m1", "Twin", "Song"), row("m2", "twin", "song")],
    )
    assert run_merge(base, extra) == 0
    assert [r["track_id"] for r in read_csv(base)] == ["dz1"]
    text = capsys.readouterr().out
    assert "conflicts kept from base: 1" in text
    assert "ambiguous keys dropped: 0" in text


def test_rows_with_an_empty_key_part_are_dropped(tmp_path, capsys):
    base, extra = merge_files(
        tmp_path,
        [row("dz1", "Alpha", "One")],
        [row("m1", "???", "!!!"), row("m2", "Gamma", "Three")],
    )
    assert run_merge(base, extra) == 0
    assert [r["track_id"] for r in read_csv(base)] == ["dz1", "m2"]
    assert "rows dropped for an empty key: 1" in capsys.readouterr().out


def test_invalid_rows_are_skipped_and_counted(tmp_path, capsys):
    base, extra = merge_files(
        tmp_path,
        [row("dz1", "Alpha", "One")],
        [row("m1", "Gamma", "Three", energy="7"), row("m2", "Delta", "Four")],
    )
    assert run_merge(base, extra) == 0
    assert [r["track_id"] for r in read_csv(base)] == ["dz1", "m2"]
    text = capsys.readouterr().out
    assert "invalid rows skipped: base 0, extra 1" in text
    assert "rows in extra: 1" in text


# --- id collisions -----------------------------------------------------------------------


def test_an_extra_id_that_is_taken_is_renamed_deterministically(tmp_path, capsys):
    base, extra = merge_files(
        tmp_path,
        [row("dz1", "Alpha", "One"), row("dz1_x2", "Beta", "Two")],
        [
            row("dz1", "Gamma", "Three"),  # taken by a base row
            row("m5", "Delta", "Four"),
            row("m5", "Epsilon", "Five"),  # taken by the previous extra row
        ],
    )
    assert run_merge(base, extra) == 0
    merged = read_csv(base)
    ids = [r["track_id"] for r in merged]
    assert ids == ["dz1", "dz1_x2", "dz1_x3", "m5", "m5_x2"]
    assert len(set(ids)) == len(ids)
    # The base rows keep their ids and data.
    assert [(r["track_id"], r["artist"]) for r in merged[:2]] == [("dz1", "Alpha"), ("dz1_x2", "Beta")]
    text = capsys.readouterr().out
    assert 'renamed id: "Gamma - Three": dz1 -> dz1_x3' in text
    assert 'renamed id: "Epsilon - Five": m5 -> m5_x2' in text


def test_the_dropped_conflict_row_does_not_count_as_an_id_collision(tmp_path, capsys):
    base, extra = merge_files(
        tmp_path,
        [row("dz1", "Alpha", "One")],
        [row("dz1", "Alpha", "One"), row("m2", "Gamma", "Three")],
    )
    assert run_merge(base, extra) == 0
    assert [r["track_id"] for r in read_csv(base)] == ["dz1", "m2"]
    assert "renamed id" not in capsys.readouterr().out


# --- backups and safety ----------------------------------------------------------------------


def test_overwriting_the_base_first_copies_it_to_dataset_generated_csv(tmp_path, capsys):
    base, extra = merge_files(tmp_path, [row("dz1", "Alpha", "One")], [row("m1", "Gamma", "Three")])
    original = base.read_bytes()
    assert run_merge(base, extra) == 0
    backup = tmp_path / "dataset.generated.csv"
    assert backup.read_bytes() == original
    assert len(read_csv(base)) == 2
    assert "Backed up base to" in capsys.readouterr().out


def test_an_existing_generated_backup_is_never_overwritten(tmp_path, capsys):
    base, extra = merge_files(tmp_path, [row("dz1", "Alpha", "One")], [row("m1", "Gamma", "Three")])
    backup = tmp_path / "dataset.generated.csv"
    backup.write_text("precious", encoding="utf-8")
    assert run_merge(base, extra) == 0
    assert backup.read_text(encoding="utf-8") == "precious"
    assert len(read_csv(base)) == 2
    assert "already exists" in capsys.readouterr().out


def test_the_same_file_under_another_path_still_gets_a_backup(tmp_path):
    base, extra = merge_files(tmp_path, [row("dz1", "Alpha", "One")], [row("m1", "Gamma", "Three")])
    roundabout = tmp_path / "sub" / ".." / "dataset.csv"
    (tmp_path / "sub").mkdir()
    assert run_merge(base, extra, roundabout) == 0
    assert (tmp_path / "dataset.generated.csv").exists()


def test_a_different_out_file_makes_no_backup_and_leaves_the_base_alone(tmp_path):
    base, extra = merge_files(tmp_path, [row("dz1", "Alpha", "One")], [row("m1", "Gamma", "Three")])
    original = base.read_bytes()
    assert run_merge(base, extra, tmp_path / "merged.csv") == 0
    assert not (tmp_path / "dataset.generated.csv").exists()
    assert base.read_bytes() == original


def test_out_may_not_be_the_extra_file(tmp_path, capsys):
    base, extra = merge_files(tmp_path, [row("dz1", "Alpha", "One")], [row("m1", "Gamma", "Three")])
    original = extra.read_bytes()
    assert run_merge(base, extra, extra) == 1
    assert extra.read_bytes() == original
    assert "--out must not be the extra file" in capsys.readouterr().err


def test_a_failed_loader_check_leaves_out_unchanged(tmp_path, monkeypatch, capsys):
    base, extra = merge_files(tmp_path, [row("dz1", "Alpha", "One")], [row("m1", "Gamma", "Three")])
    original = base.read_bytes()

    real_merge = md.merge

    def broken(base_file, extra_file):
        result = real_merge(base_file, extra_file)
        result.rows.append(dict(result.rows[0], track_id="zz9"))  # same key twice
        return result

    monkeypatch.setattr(md, "merge", broken)
    assert run_merge(base, extra) == 1
    assert base.read_bytes() == original
    assert "loader check failed" in capsys.readouterr().err
    assert [p.name for p in tmp_path.iterdir() if p.name.startswith(".")] == []


# --- bad input ---------------------------------------------------------------------------------


@pytest.mark.parametrize("missing", ["base", "extra"])
def test_a_missing_input_file_is_an_error(tmp_path, capsys, missing):
    base, extra = merge_files(tmp_path, [row("dz1", "Alpha", "One")], [row("m1", "Gamma", "Three")])
    {"base": base, "extra": extra}[missing].unlink()
    assert run_merge(base, extra, tmp_path / "merged.csv") == 1
    assert f"{missing} file not found" in capsys.readouterr().err
    assert not (tmp_path / "merged.csv").exists()


def test_a_file_without_the_required_columns_is_an_error(tmp_path, capsys):
    base, extra = merge_files(
        tmp_path,
        [row("dz1", "Alpha", "One")],
        [row("m1", "Gamma", "Three")],
        extra_columns=["track_id", "artist", "title"],
    )
    assert run_merge(base, extra, tmp_path / "merged.csv") == 1
    err = capsys.readouterr().err
    assert "dataset.manual.csv lacks required columns" in err
    assert "energy" in err
    assert not (tmp_path / "merged.csv").exists()


def test_all_three_options_are_required(capsys):
    with pytest.raises(SystemExit) as exc:
        md.main(["--base", "a.csv", "--extra", "b.csv"])
    assert exc.value.code == 2
