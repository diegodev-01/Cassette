import json
import logging

import pytest
from helpers import FIXTURES
from pydantic import ValidationError

from app.dataset import (
    DatasetError,
    DatasetRow,
    FeatureIndex,
    enrich_tracks,
    load_dataset,
    load_feature_index,
)
from app.models.track import (
    AudioFeatures,
    Playback,
    PlaybackType,
    Source,
    Track,
    make_track_id,
)

CSV_SAMPLE = FIXTURES / "dataset_sample.csv"
JSON_SAMPLE = FIXTURES / "dataset_sample.json"

CSV_HEADER = "dataset_id,artist,title,energy,valence,tempo,danceability,tags,duration_sec"


def row(**overrides) -> DatasetRow:
    data = {
        "dataset_id": "r1",
        "artist": "Velvet Comet",
        "title": "Glass Hours",
        "energy": 0.8,
        "valence": 0.6,
        "tempo": 120.0,
        "danceability": 0.7,
        "tags": ["synthwave"],
        "duration_sec": 200,
    }
    data.update(overrides)
    return DatasetRow(**data)


def track(
    artist: str = "Velvet Comet",
    title: str = "Glass Hours",
    tags: list[str] | None = None,
    audio_features: AudioFeatures | None = None,
) -> Track:
    return Track(
        track_id=make_track_id(Source.DEEZER, "1"),
        source=Source.DEEZER,
        title=title,
        artist=artist,
        duration_sec=200,
        playback=Playback(type=PlaybackType.PREVIEW, url="https://cdn.example.com/a.mp3"),
        tags=tags or [],
        audio_features=audio_features,
    )


# --- schema ---------------------------------------------------------------


def test_row_danceability_is_not_in_audio_features_or_track():
    assert "danceability" in DatasetRow.model_fields
    assert "danceability" not in AudioFeatures.model_fields
    assert "danceability" not in Track.model_fields


@pytest.mark.parametrize(
    "overrides",
    [
        {"energy": 1.1},
        {"energy": -0.1},
        {"valence": 2},
        {"tempo": 0},
        {"tempo": float("inf")},
        {"energy": float("nan")},
        {"danceability": 1.5},
        {"duration_sec": 0},
        {"artist": "  "},
        {"title": ""},
        {"dataset_id": ""},
        {"popularity": -1},
        {"popularity": 101},
        {"popularity": 1.5},
    ],
)
def test_row_rejects_out_of_range_values(overrides):
    with pytest.raises(ValueError):
        row(**overrides)


def test_row_accepts_track_id_or_dataset_id_as_the_row_id():
    base = {"artist": "A", "title": "B", "energy": 0.5, "valence": 0.5, "tempo": 100}
    assert DatasetRow(track_id="t1", **base).dataset_id == "t1"
    assert DatasetRow(dataset_id="d1", **base).dataset_id == "d1"
    assert DatasetRow.model_validate({"track_id": "t1", **base}).dataset_id == "t1"
    with pytest.raises(ValueError):
        DatasetRow(**base)


def test_row_popularity_is_optional():
    assert row().popularity is None
    assert row(popularity=0).popularity == 0
    assert row(popularity=100).popularity == 100


def test_row_is_frozen():
    # Rows are shared across requests by the indexes, so mutation must fail.
    original = row(popularity=10)
    with pytest.raises(ValidationError):
        original.energy = 0.9
    with pytest.raises(ValidationError):
        original.popularity = None
    assert original.energy == row().energy
    assert original.popularity == 10


def test_row_aliases_and_validation_still_work_when_frozen():
    base = {"artist": "A", "title": "B", "energy": 0.5, "valence": 0.5, "tempo": 100}
    assert DatasetRow(track_id="t1", **base).dataset_id == "t1"
    assert DatasetRow(dataset_id="d1", tags=[" x ", " "], **base).tags == ["x"]


# --- loader ---------------------------------------------------------------


@pytest.mark.parametrize("path", [CSV_SAMPLE, JSON_SAMPLE], ids=["csv", "json"])
def test_load_sample(path):
    rows = load_dataset(path)
    assert [r.dataset_id for r in rows] == [f"ds{i}" for i in range(1, 33)]
    first = rows[0]
    assert (first.artist, first.title) == ("Velvet Comet", "Glass Hours")
    assert (first.energy, first.valence, first.tempo) == (0.82, 0.64, 124.0)
    assert first.danceability == 0.71
    assert first.tags == ["synthwave", "night drive"]
    assert first.duration_sec == 215
    assert first.popularity == 72
    # Optional values may be empty.
    assert rows[3].danceability is None
    assert rows[4].tags == []
    assert rows[4].duration_sec is None
    assert rows[3].popularity is None


def test_csv_and_json_samples_are_equivalent():
    assert load_dataset(CSV_SAMPLE) == load_dataset(JSON_SAMPLE)


def test_load_accepts_str_path(tmp_path):
    assert len(load_dataset(str(CSV_SAMPLE))) == 32


def test_csv_without_optional_columns(tmp_path):
    path = tmp_path / "min.csv"
    path.write_text(
        "dataset_id,artist,title,energy,valence,tempo\nm1,A,B,0.5,0.5,100\n",
        encoding="utf-8",
    )
    [only] = load_dataset(path)
    assert only.danceability is None
    assert only.tags == []
    assert only.duration_sec is None


def test_csv_accepts_track_id_and_popularity_columns(tmp_path):
    path = tmp_path / "kaggle.csv"
    path.write_text(
        "track_id,artist,title,energy,valence,tempo,popularity\n"
        "k1,A,B,0.5,0.5,100,55\n"
        "k2,A,C,0.5,0.5,100,\n",
        encoding="utf-8",
    )
    rows = load_dataset(path)
    assert [(r.dataset_id, r.popularity) for r in rows] == [("k1", 55), ("k2", None)]


def test_csv_tags_are_split_on_pipe_and_cleaned(tmp_path):
    path = tmp_path / "tags.csv"
    path.write_text(
        f'{CSV_HEADER}\nt1,A,B,0.5,0.5,100,0.5," rock | |pop ",100\n',
        encoding="utf-8",
    )
    assert load_dataset(path)[0].tags == ["rock", "pop"]


def test_invalid_csv_rows_are_skipped_and_counted(tmp_path, caplog):
    path = tmp_path / "bad.csv"
    path.write_text(
        "\n".join(
            [
                CSV_HEADER,
                "ok1,A,One,0.5,0.5,100,0.5,x,100",
                "bad1,SECRET ARTIST,Two,1.5,0.5,100,0.5,x,100",  # energy > 1
                "bad2,A,Three,abc,0.5,100,0.5,x,100",  # not a number
                "bad3,A,Four,0.5,0.5,0,0.5,x,100",  # tempo 0
                "bad4,A,Five",  # too few cells
                ",A,Six,0.5,0.5,100,0.5,x,100",  # empty id
                "ok2,A,Seven,0.5,0.5,100,,,",
            ]
        ),
        encoding="utf-8",
    )
    caplog.set_level(logging.DEBUG)
    rows = load_dataset(path)
    assert [r.dataset_id for r in rows] == ["ok1", "ok2"]
    assert "2 valid, 5 skipped" in caplog.text
    assert "1, 2, 3, 4, 5" in caplog.text
    # No row content in the log.
    assert "SECRET ARTIST" not in caplog.text
    assert "Seven" not in caplog.text


def test_invalid_json_rows_are_skipped(tmp_path):
    good = json.loads(JSON_SAMPLE.read_text(encoding="utf-8"))[0]
    payload = [
        good,
        "not an object",
        None,
        {**good, "track_id": "x2", "energy": 7},
        {**good, "track_id": "x3", "tags": "not-a-list"},
        {**good, "track_id": "x4", "popularity": 101},
        {k: v for k, v in good.items() if k != "tempo"},
        {**good, "track_id": "ok2"},
    ]
    path = tmp_path / "bad.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    assert [r.dataset_id for r in load_dataset(path)] == ["ds1", "ok2"]


def test_all_rows_invalid_returns_empty_list(tmp_path):
    path = tmp_path / "none.json"
    path.write_text(json.dumps([{"x": 1}]), encoding="utf-8")
    assert load_dataset(path) == []


@pytest.mark.parametrize("name", ["data.parquet", "data.txt", "data"])
def test_unsupported_extension_raises(tmp_path, name):
    path = tmp_path / name
    path.write_text("x", encoding="utf-8")
    with pytest.raises(DatasetError, match="unsupported dataset format"):
        load_dataset(path)


def test_missing_file_raises(tmp_path):
    with pytest.raises(DatasetError, match="not found: nope.csv"):
        load_dataset(tmp_path / "nope.csv")


def test_extension_is_checked_before_existence(tmp_path):
    with pytest.raises(DatasetError, match="unsupported"):
        load_dataset(tmp_path / "missing.parquet")


@pytest.mark.parametrize(
    "name,content",
    [
        ("obj.json", '{"rows": []}'),
        ("broken.json", "[{"),
        ("binary.csv", None),
    ],
)
def test_unreadable_file_raises_dataset_error(tmp_path, name, content):
    path = tmp_path / name
    if content is None:
        path.write_bytes(b"\xff\xfe\x00\x80\x81")
    else:
        path.write_text(content, encoding="utf-8")
    with pytest.raises(DatasetError):
        load_dataset(path)


# --- index ----------------------------------------------------------------


@pytest.fixture
def index() -> FeatureIndex:
    return FeatureIndex.from_rows(load_dataset(CSV_SAMPLE))


def test_index_lookup_exact(index):
    found = index.lookup("Velvet Comet", "Glass Hours")
    assert found is not None and found.dataset_id == "ds1"


@pytest.mark.parametrize(
    "artist,title",
    [
        ("velvet comet", "GLASS HOURS"),
        ("Velvet  Comet!", "Glass-Hours"),
        ("Velvet Comet", "Glass Hours (feat. Someone Else)"),
        ("Velvet Comet", "Glass Hours [ft. Someone Else]"),
    ],
)
def test_index_lookup_normalizes_like_dedup(index, artist, title):
    found = index.lookup(artist, title)
    assert found is not None and found.dataset_id == "ds1"


def test_index_lookup_strips_feat_from_dataset_side(index):
    found = index.lookup("Quartz Avenue", "Static Bloom")
    assert found is not None and found.dataset_id == "ds3"


def test_index_lookup_miss_is_none_without_fuzzy_matching(index):
    assert index.lookup("Velvet Comet", "Glass Hour") is None
    assert index.lookup("Velvet Comets", "Glass Hours") is None
    assert index.lookup("Nobody", "Nothing") is None


def test_index_ambiguous_key_returns_none(index):
    # ds5 and ds6 differ only by a remaster suffix, so they share a key.
    assert index.lookup("Marble Echo", "Paper Moons") is None
    assert index.lookup("Marble Echo", "Paper Moons - Remastered 2011") is None


def test_index_ambiguity_is_order_independent_and_covers_three_rows():
    rows = [row(dataset_id=str(i)) for i in range(3)]
    assert FeatureIndex.from_rows(rows).lookup("Velvet Comet", "Glass Hours") is None
    other = row(dataset_id="o", title="Other")
    assert FeatureIndex.from_rows([*rows, other]).lookup("Velvet Comet", "Other") is other


def test_index_len_counts_unambiguous_keys(index):
    # 32 rows, 2 of which are ambiguous with each other.
    assert len(index) == 30
    assert len(FeatureIndex.empty()) == 0


def test_index_ignores_names_that_normalize_to_nothing():
    index = FeatureIndex.from_rows([row(artist="???", title="!!!")])
    assert len(index) == 0
    assert index.lookup("...", "???") is None


def test_load_feature_index_without_path_is_empty(caplog):
    caplog.set_level(logging.INFO)
    assert len(load_feature_index(None)) == 0


def test_load_feature_index_bad_path_is_empty_with_one_warning(tmp_path, caplog):
    caplog.set_level(logging.DEBUG)
    secret_dir = tmp_path / "private-dir"
    secret_dir.mkdir()
    result = load_feature_index(secret_dir / "missing.csv")
    assert len(result) == 0
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert "missing.csv" in warnings[0].getMessage()
    assert "private-dir" not in caplog.text


def test_load_feature_index_loads_sample():
    assert len(load_feature_index(JSON_SAMPLE)) == 30


# --- enrichment -----------------------------------------------------------


def test_enrich_sets_features_and_merges_tags(index):
    original = track(tags=["Dance"])
    [enriched] = enrich_tracks([original], index)
    assert enriched.audio_features == AudioFeatures(
        energy=0.82, valence=0.64, tempo=124.0
    )
    assert enriched.tags == ["Dance", "synthwave", "night drive"]
    # Everything else is untouched.
    assert enriched.model_dump(exclude={"audio_features", "tags"}) == original.model_dump(
        exclude={"audio_features", "tags"}
    )


def test_enrich_matches_with_normalization(index):
    [enriched] = enrich_tracks(
        [track(artist="QUARTZ AVENUE", title="Static Bloom - Remastered")], index
    )
    assert enriched.audio_features is not None
    assert enriched.audio_features.tempo == 140.0


def test_enrich_tag_dedup_is_case_insensitive_and_keeps_order(index):
    [enriched] = enrich_tracks(
        [track(artist="Copper Fields", title="Late Bloom", tags=["CHILL", "lofi"])],
        index,
    )
    assert enriched.tags == ["CHILL", "lofi", "ambient"]


def test_enrich_dedups_repeated_existing_tags(index):
    [enriched] = enrich_tracks([track(tags=["Pop", "pop", "synthwave"])], index)
    assert enriched.tags == ["Pop", "synthwave", "night drive"]


def test_enrich_does_not_overwrite_existing_features(index):
    existing = AudioFeatures(energy=0.1, valence=0.1, tempo=60.0)
    original = track(tags=["keep"], audio_features=existing)
    [result] = enrich_tracks([original], index)
    assert result.audio_features == existing
    assert result.tags == ["keep"]


def test_enrich_leaves_unmatched_and_ambiguous_tracks_null(index):
    tracks = [
        track(artist="Nobody", title="Nothing"),
        track(artist="Marble Echo", title="Paper Moons"),
    ]
    result = enrich_tracks(tracks, index)
    assert [t.audio_features for t in result] == [None, None]
    assert [t.tags for t in result] == [[], []]


def test_enrich_does_not_mutate_input(index):
    original = track(tags=["Dance"])
    snapshot = original.model_copy(deep=True)
    tracks = [original]
    result = enrich_tracks(tracks, index)
    assert result is not tracks
    assert result[0] is not original
    assert original == snapshot
    assert original.audio_features is None
    assert original.tags == ["Dance"]
    assert tracks == [original]


def test_enrich_keeps_order_and_length(index):
    tracks = [
        track(artist="Nobody", title="Nothing"),
        track(),
        track(artist="Hollow Pines", title="Last Train Home"),
    ]
    result = enrich_tracks(tracks, index)
    assert [t.audio_features is not None for t in result] == [False, True, True]
    assert [t.artist for t in result] == [t.artist for t in tracks]


def test_enrich_with_empty_index_changes_nothing():
    tracks = [track()]
    assert enrich_tracks(tracks, FeatureIndex.empty()) == tracks


def test_enrich_track_that_fails_validation_is_left_unchanged():
    # model_construct skips validation, to simulate a bad row reaching the index.
    bad = DatasetRow.model_construct(
        dataset_id="bad",
        artist="Velvet Comet",
        title="Glass Hours",
        energy=5.0,
        valence=0.5,
        tempo=100.0,
        danceability=None,
        tags=["leak"],
        duration_sec=None,
    )
    index = FeatureIndex.from_rows([bad, row(dataset_id="ok", artist="Other", title="Song")])
    assert index.lookup("Velvet Comet", "Glass Hours") is bad
    original = track()
    other = track(artist="Other", title="Song")
    result = enrich_tracks([original, other], index)
    assert result[0] == original
    assert result[0].audio_features is None
    assert result[0].tags == []
    # A failure on one track does not affect the rest.
    assert result[1].audio_features is not None
