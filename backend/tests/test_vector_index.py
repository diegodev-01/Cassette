import math

import numpy as np
import pytest
from helpers import FIXTURES

from app.aggregator.dedup import dedup_key
from app.dataset import DatasetRow, load_dataset
from app.recommender import (
    VectorIndex,
    build_vector_index,
    make_vector,
    mean_danceability,
    row_vector,
    tempo_norm,
)
from app.recommender.index import artist_key

SAMPLE = FIXTURES / "dataset_sample.csv"


def row(dataset_id="r1", **overrides) -> DatasetRow:
    data = {
        "dataset_id": dataset_id,
        "artist": f"Artist {dataset_id}",
        "title": f"Title {dataset_id}",
        "energy": 0.5,
        "valence": 0.5,
        "tempo": 130.0,
        "danceability": 0.5,
    }
    data.update(overrides)
    return DatasetRow(**data)


@pytest.fixture(scope="module")
def sample_rows() -> list[DatasetRow]:
    return load_dataset(SAMPLE)


# --- vectors ---------------------------------------------------------------


@pytest.mark.parametrize(
    "tempo,expected",
    [(60, 0.0), (130, 0.5), (200, 1.0), (30, 0.0), (1, 0.0), (240, 1.0), (95, 0.25)],
)
def test_tempo_norm_clips_to_unit_range(tempo, expected):
    assert tempo_norm(tempo) == pytest.approx(expected)


def test_make_vector_layout_and_dtype():
    vector = make_vector(energy=0.8, valence=0.3, tempo=130.0, danceability=0.6)
    assert vector.dtype == np.float32
    assert vector.shape == (4,)
    assert vector.tolist() == pytest.approx([0.8, 0.3, 0.5, 0.6])


def test_row_vector_uses_row_values():
    vector = row_vector(row(energy=0.9, valence=0.1, tempo=200, danceability=0.2), 0.7)
    assert vector.tolist() == pytest.approx([0.9, 0.1, 1.0, 0.2])


def test_row_vector_imputes_missing_danceability():
    vector = row_vector(row(danceability=None), 0.37)
    assert vector[3] == pytest.approx(0.37)


def test_mean_danceability_ignores_missing_values():
    rows = [row("a", danceability=0.2), row("b", danceability=None), row("c", danceability=0.6)]
    assert mean_danceability(rows) == pytest.approx(0.4)


def test_mean_danceability_falls_back_to_half():
    assert mean_danceability([]) == 0.5
    assert mean_danceability([row(danceability=None)]) == 0.5


def test_index_imputes_with_dataset_mean():
    index = VectorIndex.from_rows(
        [row("a", danceability=0.2), row("b", danceability=0.6), row("c", danceability=None)]
    )
    assert index.default_danceability == pytest.approx(0.4)
    # `c` sits exactly on a query that carries the imputed value.
    [(nearest, distance)] = index.search(make_vector(0.5, 0.5, 130.0, 0.4), 1)
    assert nearest.dataset_id == "c"
    assert distance == pytest.approx(0.0, abs=1e-6)


def test_index_without_any_danceability_imputes_half():
    index = VectorIndex.from_rows([row("a", danceability=None)])
    assert index.default_danceability == 0.5


# --- index -----------------------------------------------------------------


def test_search_returns_rows_with_l2_distance():
    index = VectorIndex.from_rows(
        [
            row("a", energy=0.0, valence=0.0, tempo=60, danceability=0.0),
            row("b", energy=0.3, valence=0.4, tempo=60, danceability=0.0),
        ]
    )
    results = index.search(make_vector(0.0, 0.0, 60, 0.0), 2)
    assert [(r.dataset_id, d) for r, d in results] == [
        ("a", pytest.approx(0.0)),
        ("b", pytest.approx(0.5)),
    ]


def test_search_on_sample_is_deterministic_and_sorted(sample_rows):
    index = VectorIndex.from_rows(sample_rows)
    query = make_vector(0.8, 0.6, 124.0, 0.7)
    first = index.search(query, 8)
    second = VectorIndex.from_rows(list(reversed(sample_rows))).search(query, 8)
    assert [r.dataset_id for r, _ in first] == [r.dataset_id for r, _ in second]
    distances = [d for _, d in first]
    assert distances == sorted(distances)
    assert [r.dataset_id for r, _ in first][:4] == ["ds9", "ds10", "ds1", "ds11"]


def test_search_distance_matches_numpy(sample_rows):
    index = VectorIndex.from_rows(sample_rows)
    query = make_vector(0.8, 0.6, 124.0, 0.7)
    for found, distance in index.search(query, 5):
        expected = math.dist(
            query.tolist(), row_vector(found, index.default_danceability).tolist()
        )
        assert distance == pytest.approx(expected, abs=1e-5)


def test_search_breaks_ties_by_dataset_id_regardless_of_input_order():
    rows = [row(i) for i in ("c", "a", "d", "b")]  # identical vectors
    query = make_vector(0.5, 0.5, 130.0, 0.5)
    for ordering in (rows, list(reversed(rows)), rows[1:] + rows[:1]):
        results = VectorIndex.from_rows(ordering).search(query, 2)
        assert [r.dataset_id for r, _ in results] == ["a", "b"]


def test_search_tie_at_the_boundary_is_resolved_across_the_whole_tie_group():
    near = row("z-near", energy=0.5)
    ties = [row(f"t{i}", energy=0.6) for i in (3, 1, 2)]
    results = VectorIndex.from_rows([near, *ties]).search(make_vector(0.5, 0.5, 130.0, 0.5), 2)
    assert [r.dataset_id for r, _ in results] == ["z-near", "t1"]


def test_search_with_500_identical_rows_is_deterministic_and_complete():
    ids = [f"r{i:03d}" for i in range(500)]
    query = make_vector(0.5, 0.5, 130.0, 0.5)
    expected = ids[:5]
    # Any input order: the 5 lowest ids win, so FAISS's own order of the tied
    # rows must not decide the result.
    for ordering in (ids, ids[::-1], ids[250:] + ids[:250]):
        index = VectorIndex.from_rows([row(i) for i in ordering])
        results = index.search(query, 5)
        assert [r.dataset_id for r, _ in results] == expected
        assert all(d == pytest.approx(0.0, abs=1e-6) for _, d in results)
        assert [r.dataset_id for r, _ in index.search(query, 500)] == ids


def test_search_tie_group_larger_than_k_is_fully_considered():
    # 3 rows are nearer. The 497 others tie for the 4th and 5th places.
    near = [row(f"z{i}", energy=0.5) for i in range(3)]
    ties = [row(f"t{i:03d}", energy=0.6) for i in range(497)]
    index = VectorIndex.from_rows([*near, *ties[::-1]])
    results = index.search(make_vector(0.5, 0.5, 130.0, 0.5), 5)
    assert [r.dataset_id for r, _ in results] == ["z0", "z1", "z2", "t000", "t001"]


def test_search_positions_match_search_and_precomputed_keys(sample_rows):
    index = VectorIndex.from_rows(sample_rows)
    query = make_vector(0.8, 0.6, 124.0, 0.7)
    positions = index.search_positions(query, 6)
    assert [index.rows[p] for p, _ in positions] == [r for r, _ in index.search(query, 6)]
    first = index.rows[positions[0][0]]
    assert index.dedup_key_at(positions[0][0]) == dedup_key(first.artist, first.title)
    assert index.artist_key_at(positions[0][0]) == artist_key(first.artist)
    assert index.artist_count(artist_key("Velvet Comet")) == 4
    assert index.artist_count(artist_key("Marble Echo")) == 2
    assert index.artist_count("no such artist") == 0
    assert index.max_artist_count == 4


def test_index_precomputes_the_detected_language_of_every_row():
    rows = [
        row("a", title="Mañana", artist="Los Prisioneros"),
        row("b", title="Love Me Like You Do", artist="Ellie Goulding"),
        row("c", title="夜に駆ける", artist="YOASOBI"),
        row("d", title="Zzz", artist="Qqq", tags=["k-pop"]),
        row("z9"),
    ]
    index = VectorIndex.from_rows(rows)
    assert [(index.language_at(i).language, index.language_at(i).confidence) for i in range(5)] == [
        ("es", "high"),
        ("en", "high"),
        ("ja", "high"),
        ("ko", "low"),
        (None, "low"),
    ]


def test_search_accepts_a_non_contiguous_float64_query():
    index = VectorIndex.from_rows([row("a"), row("b", energy=0.9)])
    wide = np.zeros((4, 2), dtype=np.float64)
    wide[:, 0] = make_vector(0.5, 0.5, 130.0, 0.5)
    query = wide[:, 0]  # a strided view, not contiguous
    assert not query.flags.c_contiguous
    [(nearest, _)] = index.search(query, 1)
    assert nearest.dataset_id == "a"


def test_search_k_larger_than_index_returns_everything(sample_rows):
    index = VectorIndex.from_rows(sample_rows)
    assert len(index.search(make_vector(0.5, 0.5, 100, 0.5), 1000)) == len(sample_rows)


@pytest.mark.parametrize("k", [0, -3])
def test_search_with_non_positive_k_is_empty(sample_rows, k):
    assert VectorIndex.from_rows(sample_rows).search(make_vector(0.5, 0.5, 100, 0.5), k) == []


def test_empty_index():
    index = VectorIndex.from_rows([])
    assert len(index) == 0
    assert index.rows == ()
    assert index.search(make_vector(0.5, 0.5, 100, 0.5), 5) == []


def test_build_vector_index_returns_none_without_rows():
    assert build_vector_index([]) is None


def test_build_vector_index_builds_from_rows(sample_rows):
    index = build_vector_index(sample_rows)
    assert index is not None and len(index) == len(sample_rows)


def test_build_vector_index_never_raises(monkeypatch, caplog):
    def boom(rows):
        raise RuntimeError("secret detail")

    monkeypatch.setattr(VectorIndex, "from_rows", staticmethod(boom))
    assert build_vector_index([row()]) is None
    assert "RuntimeError" in caplog.text
    assert "secret detail" not in caplog.text
