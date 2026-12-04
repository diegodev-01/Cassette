"""Tests for `scripts/build_dataset.py`. Pure functions only: no network."""

import csv
from collections import Counter

import httpx
import pytest

from app.aggregator.dedup import dedup_key
from app.dataset import DatasetRow, FeatureIndex, load_dataset
from scripts import build_dataset as bd

# --- sample records (trimmed from live responses; no URLs or tokens) --------

DEEZER_CHART_ITEM = {
    "id": 3135556,
    "title": "Harder, Better, Faster, Stronger",
    "duration": 226,
    "rank": 810329,
    "artist": {"id": 27, "name": "Daft Punk"},
}
DEEZER_DETAIL = {
    "id": 3135556,
    "readable": True,
    "title": "Harder, Better, Faster, Stronger",
    "duration": 226,
    "rank": 810329,
    "bpm": 123.4,
    "gain": -12.4,
    "artist": {"id": 27, "name": "Daft Punk"},
}
AUDIUS_ITEM = {
    "id": "3AMEjOV",
    "title": "kapyo, artikko - aloe vera",
    "genre": "Electronic",
    "mood": "Fiery",
    "duration": 211,
    "play_count": 369,
    "bpm": 151,
    "musical_key": "C minor",
    "is_streamable": True,
    "is_unlisted": False,
    "is_delete": False,
    "user": {"name": "Kapyo"},
}


def candidate(**overrides) -> bd.Candidate:
    data = {
        "source": "deezer",
        "native_id": "1",
        "artist": "Artist",
        "title": "Title",
        "genre": "rock",
        "tempo": 120.0,
        "tempo_tag": "deezer_bpm",
        "duration_sec": 200,
        "popularity_raw": 1000.0,
    }
    data.update(overrides)
    return bd.Candidate(**data)


def built(**overrides) -> bd.BuiltRow:
    cand = candidate(**overrides)
    csv_row = bd.map_candidate(cand, 50)
    row = bd.validate_row(csv_row)
    assert row is not None
    return bd.BuiltRow(cand, csv_row, row)


# --- tempo -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("bpm", "expected"),
    [(120, 120), (60, 60), (200, 200), (45, 90), (30, 60), (230, 115), (400, 200)],
)
def test_fold_tempo_into_range(bpm, expected):
    assert bd.fold_tempo(bpm) == expected
    assert bd.TEMPO_MIN <= bd.fold_tempo(bpm) <= bd.TEMPO_MAX


def test_resolve_tempo_uses_real_bpm_and_marks_folding():
    plain = bd.resolve_tempo(123.44, "rock", source="deezer")
    assert plain == bd.TempoResult(123.4, "deezer_bpm")
    # A genre without a range gets no half/double correction, only the fold.
    folded = bd.resolve_tempo(260, "polka", source="audius")
    assert folded == bd.TempoResult(130.0, "audius_bpm_folded")


# --- double-time correction --------------------------------------------------


def test_genre_bpm_range_covers_every_prior_and_stays_inside_the_fold_range():
    assert set(bd.GENRE_BPM_RANGE) == set(bd.GENRE_PRIORS)
    for genre, (low, high) in bd.GENRE_BPM_RANGE.items():
        assert bd.TEMPO_MIN <= low < high <= bd.TEMPO_MAX, genre
    # Slow genres cap lower than fast ones.
    for slow in ("r&b", "jazz", "reggae", "folk", "classical", "ambient"):
        assert bd.GENRE_BPM_RANGE[slow][1] <= 160
    for fast in ("electronic", "metal", "hip-hop", "pop", "rock", "latin"):
        assert bd.GENRE_BPM_RANGE[fast][1] >= 150
    assert max(high for _, high in bd.GENRE_BPM_RANGE.values()) > 180


def test_correction_halves_a_bpm_above_the_range():
    assert bd.correct_double_time(152.6, "pop") == (76.3, "halved")
    result = bd.resolve_tempo(152.6, "pop", source="deezer")
    assert result == bd.TempoResult(76.3, "deezer_bpm_halved")


def test_correction_doubles_a_bpm_below_the_range():
    # Dubstep-like electronic reported at half time.
    assert bd.correct_double_time(70.0, "electronic") == (140.0, "doubled")
    result = bd.resolve_tempo(70.0, "electronic", source="audius")
    assert result == bd.TempoResult(140.0, "audius_bpm_doubled")


@pytest.mark.parametrize(
    ("bpm", "genre"),
    [(120.0, "pop"), (70.0, "pop"), (150.0, "pop"), (60.0, "jazz"), (140.0, "jazz")],
)
def test_no_correction_inside_the_range_including_the_bounds(bpm, genre):
    assert bd.correct_double_time(bpm, genre) == (bpm, None)
    result = bd.resolve_tempo(bpm, genre, source="deezer")
    assert result == bd.TempoResult(bpm, "deezer_bpm")


def test_no_correction_when_the_halved_or_doubled_value_is_also_outside(monkeypatch):
    monkeypatch.setitem(bd.GENRE_BPM_RANGE, "narrow", (100.0, 120.0))
    assert bd.correct_double_time(130.0, "narrow") == (130.0, None)  # half is 65
    assert bd.correct_double_time(90.0, "narrow") == (90.0, None)  # double is 180
    # r&b is (60, 135): 280 / 2 = 140 is still above the range.
    assert bd.correct_double_time(280.0, "r&b") == (280.0, None)
    # metal is (65, 190): 25 * 2 = 50 is still below the range.
    assert bd.correct_double_time(25.0, "metal") == (25.0, None)


def test_unknown_genre_gets_no_correction():
    assert bd.correct_double_time(300.0, "polka") == (300.0, None)
    assert bd.correct_double_time(30.0, "polka") == (30.0, None)


def test_at_most_one_correction_is_applied_and_the_fold_runs_after():
    # pop is (70, 150): 300 halves once to 150 (the bound counts as inside).
    assert bd.correct_double_time(300.0, "pop") == (150.0, "halved")
    # jazz is (60, 140): 320 would need two halvings (320 -> 160 -> 80). The
    # correction does not chain, so only the fold acts, and it stops at 160
    # because that is already inside 60-200.
    assert bd.correct_double_time(320.0, "jazz") == (320.0, None)
    assert bd.resolve_tempo(320.0, "jazz", source="deezer") == bd.TempoResult(
        160.0, "deezer_bpm_folded"
    )
    # Doubling does not chain either: 25 -> 50 is outside metal, so only the fold acts.
    assert bd.resolve_tempo(25.0, "metal", source="deezer") == bd.TempoResult(
        100.0, "deezer_bpm_folded"
    )


def test_a_corrected_value_never_needs_the_fold():
    for genre, (low, high) in bd.GENRE_BPM_RANGE.items():
        halved = bd.resolve_tempo(high + 1, genre, source="deezer")
        assert halved is not None and halved.tag == "deezer_bpm_halved", genre
        assert low <= halved.tempo <= high
        doubled = bd.resolve_tempo(low - 1, genre, source="audius")
        assert doubled is not None and doubled.tag == "audius_bpm_doubled", genre
        assert low <= doubled.tempo <= high


def test_provenance_tag_reaches_feature_source():
    cand, _ = bd.parse_deezer(DEEZER_CHART_ITEM, {**DEEZER_DETAIL, "bpm": 152.6}, "pop")
    assert cand is not None and cand.tempo_tag == "deezer_bpm_halved"
    csv_row = bd.build_rows([cand], Counter())[0].csv_row
    assert csv_row["feature_source"].startswith(
        "tempo:deezer_bpm_halved;energy:heuristic"
    )
    audius, _ = bd.parse_audius({**AUDIUS_ITEM, "bpm": 70}, "electronic")
    assert audius is not None and audius.tempo_tag == "audius_bpm_doubled"
    audius_row = bd.build_rows([audius], Counter())[0].csv_row
    assert "tempo:audius_bpm_doubled;" in audius_row["feature_source"]


def test_heuristics_receive_the_corrected_tempo():
    detail = {**DEEZER_DETAIL, "bpm": 152.6, "gain": -10.0}
    cand, _ = bd.parse_deezer(DEEZER_CHART_ITEM, detail, "pop")
    assert cand is not None and cand.tempo == 76.3
    csv_row = bd.map_candidate(cand, 50)
    assert csv_row["tempo"] == "76.3"
    row_id = cand.row_id
    expected = {
        "energy": lambda t: bd.estimate_energy(row_id, "pop", t, gain=-10.0),
        "valence": lambda t: bd.estimate_valence(row_id, "pop", t),
        "danceability": lambda t: bd.estimate_danceability(row_id, "pop", t),
    }
    for name, estimate in expected.items():
        assert float(csv_row[name]) == pytest.approx(estimate(76.3), abs=1e-9)
        assert float(csv_row[name]) != pytest.approx(estimate(152.6), abs=1e-9)


@pytest.mark.parametrize("missing", [0, 0.0, None, "120", -5, float("nan"), 5, 5000])
def test_resolve_tempo_skips_by_default_when_bpm_is_missing_or_implausible(missing):
    assert bd.resolve_tempo(missing, "rock", source="deezer") is None


def test_resolve_tempo_genre_default_fallback():
    result = bd.resolve_tempo(0, "metal", source="deezer", fallback="genre-default")
    assert result == bd.TempoResult(float(bd.GENRE_PRIORS["metal"].tempo), "genre_default")
    unknown = bd.resolve_tempo(None, "polka", source="deezer", fallback="genre-default")
    assert unknown == bd.TempoResult(float(bd.DEFAULT_PRIOR.tempo), "genre_default")
    # A real BPM wins over the fallback.
    real = bd.resolve_tempo(100, "metal", source="deezer", fallback="genre-default")
    assert real == bd.TempoResult(100.0, "deezer_bpm")


def test_all_genre_default_tempos_are_inside_the_fold_range():
    for prior in (*bd.GENRE_PRIORS.values(), bd.DEFAULT_PRIOR):
        assert bd.TEMPO_MIN <= prior.tempo <= bd.TEMPO_MAX


def test_every_source_genre_has_a_prior():
    labels = set(bd.DEEZER_GENRES.values()) | set(bd.AUDIUS_GENRES.values())
    assert labels <= bd.GENRE_PRIORS.keys()


# --- heuristics --------------------------------------------------------------

GENRES = [*bd.GENRE_PRIORS, "unknown-genre"]
TEMPOS = [60.0, 85.0, 120.0, 160.0, 200.0]


def test_heuristics_stay_in_unit_range_for_every_input_combination():
    for genre in GENRES:
        for tempo in TEMPOS:
            for gain in (None, -40.0, -16.0, -5.0, 5.0, 99.0):
                for mood in (None, *bd.MOOD_ENERGY_DELTA, "NOT-A-MOOD"):
                    energy = bd.estimate_energy("dz1", genre, tempo, gain=gain, mood=mood)
                    assert 0.0 <= energy <= 1.0
                    for mode in (None, "major", "minor"):
                        valence = bd.estimate_valence(
                            "dz1", genre, tempo, mood=mood, mode=mode
                        )
                        assert 0.0 <= valence <= 1.0
            assert 0.0 <= bd.estimate_danceability("dz1", genre, tempo) <= 1.0


def test_heuristics_are_deterministic():
    args = ("dz42", "jazz", 101.5)
    assert bd.estimate_energy(*args, gain=-9.0, mood="peaceful") == bd.estimate_energy(
        *args, gain=-9.0, mood="peaceful"
    )
    assert bd.estimate_valence(*args, mood="upbeat", mode="major") == bd.estimate_valence(
        *args, mood="upbeat", mode="major"
    )
    assert bd.estimate_danceability(*args) == bd.estimate_danceability(*args)


def test_jitter_is_bounded_deterministic_and_varies_by_id_and_feature():
    values = [bd.jitter(f"dz{i}", "energy") for i in range(500)]
    assert all(abs(v) <= bd.JITTER_MAX for v in values)
    assert bd.JITTER_MAX <= 0.03
    assert len(set(values)) > 450
    assert bd.jitter("dz1", "energy") == bd.jitter("dz1", "energy")
    assert bd.jitter("dz1", "energy") != bd.jitter("dz1", "valence")
    # Both signs occur, so the jitter does not bias the features.
    assert min(values) < 0 < max(values)


def test_jitter_moves_a_feature_by_at_most_jitter_max():
    # Mid-range inputs, so clipping cannot hide the offset.
    for i in range(200):
        track_id = f"dz{i}"
        base = bd.prior_for("pop")
        raw_valence = (
            bd.VALENCE_WEIGHTS["prior"] * base.valence
            + bd.VALENCE_WEIGHTS["tempo"] * bd.tempo_term(120.0)
        ) / sum(bd.VALENCE_WEIGHTS.values())
        got = bd.estimate_valence(track_id, "pop", 120.0)
        assert abs(got - raw_valence) <= bd.JITTER_MAX + 0.0005  # +rounding to 3 dp


def test_no_two_rows_share_an_identical_vector():
    rows = [
        (
            bd.estimate_energy(f"dz{i}", "pop", 120.0, gain=-8.0),
            bd.estimate_valence(f"dz{i}", "pop", 120.0),
            bd.estimate_danceability(f"dz{i}", "pop", 120.0),
        )
        for i in range(300)
    ]
    assert len(set(rows)) == len(rows)


def test_energy_follows_genre_tempo_and_loudness():
    metal = bd.estimate_energy("a", "metal", 150.0, gain=-6.0)
    classical = bd.estimate_energy("a", "classical", 70.0, gain=-15.0)
    assert metal > classical + 0.4
    loud = bd.estimate_energy("a", "pop", 120.0, gain=-5.0)
    quiet = bd.estimate_energy("a", "pop", 120.0, gain=-16.0)
    assert loud > quiet + 0.15


def test_loudness_term_ignores_unusable_gain():
    assert bd.loudness_term(None) is None
    assert bd.loudness_term(float("nan")) is None
    assert bd.loudness_term(-500.0) is None
    assert bd.loudness_term(bd.GAIN_QUIET) == 0.0
    assert bd.loudness_term(bd.GAIN_LOUD) == 1.0


def test_mood_map_covers_the_same_moods_and_moves_features_the_expected_way():
    assert bd.MOOD_ENERGY_DELTA.keys() == bd.MOOD_VALENCE_DELTA.keys()
    assert all(abs(v) <= 0.25 for v in bd.MOOD_ENERGY_DELTA.values())
    assert all(abs(v) <= 0.25 for v in bd.MOOD_VALENCE_DELTA.values())

    def energy(mood):
        return bd.estimate_energy("t", "pop", 110.0, mood=mood)

    def valence(mood):
        return bd.estimate_valence("t", "pop", 110.0, mood=mood)

    assert energy("Energizing") > energy(None) > energy("Peaceful")
    assert energy("Aggressive") > energy("Tender")
    assert valence("Upbeat") > valence(None) > valence("Melancholy")
    assert valence("Aggressive") < valence(None)
    # Lookup ignores case and surrounding spaces; unknown moods change nothing.
    assert energy(" FIERY ") == energy("fiery")
    assert energy("no such mood") == energy(None)


def test_musical_mode_shifts_valence_and_parses_audius_keys():
    assert bd.parse_mode("E flat minor") == "minor"
    assert bd.parse_mode("C major") == "major"
    assert bd.parse_mode("nonsense") is None
    assert bd.parse_mode(None) is None
    major = bd.estimate_valence("t", "rock", 120.0, mode="major")
    minor = bd.estimate_valence("t", "rock", 120.0, mode="minor")
    assert major > minor


def test_genre_priors_leave_room_for_valence_contrast():
    valences = [p.valence for p in bd.GENRE_PRIORS.values()]
    assert min(valences) <= 0.35
    assert max(valences) >= 0.65


# --- popularity --------------------------------------------------------------


def test_log_scale_popularity_spans_zero_to_hundred_and_is_monotonic():
    result = bd.log_scale_popularity([10, 1_000, 100_000, 10_000_000])
    assert result[0] == 0
    assert result[-1] == 100
    assert result == sorted(result)
    # Log scale: equal ratios give roughly equal steps (not linear).
    assert 30 <= result[1] <= 40


def test_log_scale_popularity_edge_cases():
    assert bd.log_scale_popularity([]) == []
    assert bd.log_scale_popularity([None, None]) == [None, None]
    assert bd.log_scale_popularity([500, 500]) == [50, 50]
    assert bd.log_scale_popularity([None, 0, 99]) == [None, 0, 100]
    assert bd.log_scale_popularity([-1, 5, 50]) == [None, 0, 100]


def test_each_source_is_scaled_separately():
    cands = [
        candidate(source="deezer", native_id="1", popularity_raw=1_000),
        candidate(source="deezer", native_id="2", popularity_raw=900_000),
        candidate(source="audius", native_id="a", popularity_raw=5, artist="B", title="b"),
        candidate(source="audius", native_id="b", popularity_raw=50_000, artist="C", title="c"),
    ]
    rows = bd.build_rows(cands, Counter())
    pops = {b.row.dataset_id: b.row.popularity for b in rows}
    assert pops == {"dz1": 0, "dz2": 100, "aua": 0, "aub": 100}


# --- mapping -----------------------------------------------------------------


def test_deezer_sample_maps_to_a_valid_row():
    cand, reason = bd.parse_deezer(DEEZER_CHART_ITEM, DEEZER_DETAIL, "electronic")
    assert reason is None and cand is not None
    rows = bd.build_rows([cand], Counter())
    assert len(rows) == 1
    row = rows[0].row
    assert row.dataset_id == "dz3135556"
    assert (row.artist, row.title) == ("Daft Punk", "Harder, Better, Faster, Stronger")
    assert row.tempo == 123.4
    assert row.duration_sec == 226
    assert row.tags == ["electronic"]
    assert row.popularity == 50  # single-row batch: degenerate scale
    assert all(0 <= v <= 1 for v in (row.energy, row.valence, row.danceability))
    source = rows[0].csv_row["feature_source"]
    assert "tempo:deezer_bpm" in source
    assert "energy:heuristic" in source and "valence:heuristic" in source
    assert "danceability:heuristic" in source
    assert "popularity:deezer_rank" in source


def test_audius_sample_maps_to_a_valid_row():
    cand, reason = bd.parse_audius(AUDIUS_ITEM, "electronic")
    assert reason is None and cand is not None
    assert cand.mood == "fiery" and cand.mode == "minor"
    rows = bd.build_rows([cand], Counter())
    row = rows[0].row
    assert row.dataset_id == "au3AMEjOV"
    assert (row.artist, row.title) == ("Kapyo", "kapyo, artikko - aloe vera")
    assert row.tempo == 151.0
    assert row.tags == ["electronic", "fiery"]
    assert row.duration_sec == 211
    assert "tempo:audius_bpm" in rows[0].csv_row["feature_source"]
    assert "popularity:audius_play_count" in rows[0].csv_row["feature_source"]


def test_mapped_rows_never_contain_urls_or_tokens():
    detail = {**DEEZER_DETAIL, "preview": "https://cdn.example/x.mp3?hdnea=SECRET",
              "track_token": "SECRET", "link": "https://www.deezer.com/track/1"}
    cand, _ = bd.parse_deezer(DEEZER_CHART_ITEM, detail, "pop")
    csv_row = bd.build_rows([cand], Counter())[0].csv_row
    assert set(csv_row) == set(bd.CSV_COLUMNS)
    assert not any("SECRET" in v or "http" in v for v in csv_row.values())


def test_parse_deezer_skip_reasons():
    assert bd.parse_deezer(DEEZER_CHART_ITEM, None, "pop") == (None, "detail_failed")
    assert bd.parse_deezer(DEEZER_CHART_ITEM, {"error": {"code": 800}}, "pop") == (
        None,
        "detail_failed",
    )
    assert bd.parse_deezer(DEEZER_CHART_ITEM, {**DEEZER_DETAIL, "bpm": 0}, "pop") == (
        None,
        "no_bpm",
    )
    assert bd.parse_deezer(
        DEEZER_CHART_ITEM, {**DEEZER_DETAIL, "readable": False}, "pop"
    ) == (None, "unreadable")
    zero_duration = {**DEEZER_CHART_ITEM, "duration": 0}
    assert bd.parse_deezer(zero_duration, {**DEEZER_DETAIL, "duration": 0}, "pop") == (
        None,
        "invalid",
    )
    fallback, _ = bd.parse_deezer(
        DEEZER_CHART_ITEM, {**DEEZER_DETAIL, "bpm": 0}, "pop", fallback="genre-default"
    )
    assert fallback is not None and fallback.tempo_tag == "genre_default"


def test_parse_audius_skip_reasons():
    assert bd.parse_audius({**AUDIUS_ITEM, "is_unlisted": True}, "pop") == (
        None,
        "not_streamable",
    )
    assert bd.parse_audius({**AUDIUS_ITEM, "is_stream_gated": True}, "pop")[1] == "not_streamable"
    assert bd.parse_audius({**AUDIUS_ITEM, "bpm": None}, "pop") == (None, "no_bpm")
    assert bd.parse_audius({**AUDIUS_ITEM, "user": {}}, "pop") == (None, "invalid")


# --- duration filter ---------------------------------------------------------


def test_max_duration_constant_and_cli_override():
    assert bd.MAX_DURATION_SEC == 1200
    assert bd.parse_args([]).max_duration == 1200
    assert bd.parse_args(["--max-duration", "600"]).max_duration == 600
    with pytest.raises(SystemExit):
        bd.parse_args(["--max-duration", "0"])


def test_deezer_track_over_the_limit_is_skipped_and_the_limit_is_inclusive():
    over = {**DEEZER_DETAIL, "duration": 1201}
    assert bd.parse_deezer(DEEZER_CHART_ITEM, over, "pop") == (None, "too_long")
    at_limit = {**DEEZER_DETAIL, "duration": 1200}
    cand, reason = bd.parse_deezer(DEEZER_CHART_ITEM, at_limit, "pop")
    assert reason is None and cand is not None and cand.duration_sec == 1200
    # The CLI value reaches the parser.
    assert bd.parse_deezer(DEEZER_CHART_ITEM, DEEZER_DETAIL, "pop", max_duration=200) == (
        None,
        "too_long",
    )


def test_audius_track_over_the_limit_is_skipped():
    assert bd.parse_audius({**AUDIUS_ITEM, "duration": 3600}, "pop") == (None, "too_long")
    assert bd.parse_audius({**AUDIUS_ITEM, "duration": 1200}, "pop")[0] is not None
    assert bd.parse_audius(AUDIUS_ITEM, "pop", max_duration=100)[1] == "too_long"


class FakeFetcher:
    def __init__(self, payload):
        self.payload = payload

    async def get_json(self, url, params=None):
        return self.payload


async def test_collect_counts_long_audius_tracks_and_honours_the_override():
    items = [
        {**AUDIUS_ITEM, "id": "short", "title": "short", "duration": 200},
        {**AUDIUS_ITEM, "id": "long", "title": "long", "duration": 2400},
    ]
    fetcher = FakeFetcher({"data": items})
    stats: Counter[str] = Counter()
    out = await bd.collect_audius(fetcher, 400, "skip", stats)
    assert {c.native_id for c in out} == {"short"}
    assert stats["audius_skipped_too_long"] == len(bd.AUDIUS_GENRES)
    stats = Counter()
    out = await bd.collect_audius(fetcher, 400, "skip", stats, max_duration=3000)
    assert "long" in {c.native_id for c in out}
    assert stats["audius_skipped_too_long"] == 0


def test_summary_reports_duration_skips_and_tempo_corrections():
    rows = [
        built(native_id="1", artist="A", title="One", genre="pop", tempo=76.3,
              tempo_tag="deezer_bpm_halved"),
        built(native_id="2", artist="B", title="Two", genre="electronic", tempo=140.0,
              tempo_tag="audius_bpm_doubled", source="audius"),
        built(native_id="3", artist="C", title="Three", genre="rock"),
    ]
    stats = Counter({"deezer_skipped_too_long": 4, "audius_skipped_too_long": 2})
    text = bd.format_summary(rows, stats, written=None, max_duration=1200)
    assert "tracks skipped for duration over the limit: audius=2, deezer=4 (limit 1200 s)" in text
    assert "tempo corrections (genre-range double/half): halved=1, doubled=1" in text
    empty = bd.format_summary(rows, Counter(), written=None)
    assert "duration over the limit: 0 (limit 1200 s)" in empty


def test_invalid_rows_are_dropped_and_counted():
    stats: Counter[str] = Counter()
    # A 2-hour BPM can never come out of resolve_tempo, so force a bad tempo.
    bad = candidate(native_id="bad", tempo=0.0)
    good = candidate(native_id="good")
    rows = bd.build_rows([bad, good], stats)
    assert [b.row.dataset_id for b in rows] == ["dzgood"]
    assert stats["invalid_rows_dropped"] == 1


# --- dedup -------------------------------------------------------------------


def test_dedup_prefers_deezer_over_audius_for_the_same_song():
    deezer = built(source="deezer", native_id="1", artist="Daft Punk", title="One More Time")
    audius = built(source="audius", native_id="a", artist="daft punk", title="One More Time (feat. X)")
    stats: Counter[str] = Counter()
    for order in ([deezer, audius], [audius, deezer]):
        kept = bd.dedupe_rows(order, stats)
        assert [b.row.dataset_id for b in kept] == ["dz1"]
    assert stats["cross_source_duplicates_dropped"] == 2


def test_dedup_drops_every_row_of_an_ambiguous_key():
    a = built(source="deezer", native_id="1", artist="Band", title="Song")
    b = built(source="deezer", native_id="2", artist="Band", title="Song (Remastered)")
    c = built(source="audius", native_id="x", artist="Band", title="Song")
    other = built(source="deezer", native_id="3", artist="Other", title="Tune")
    stats: Counter[str] = Counter()
    kept = bd.dedupe_rows([a, b, c, other], stats)
    assert [k.row.dataset_id for k in kept] == ["dz3"]
    assert stats["ambiguous_key_rows_dropped"] == 3


def test_dedup_drops_unusable_keys_and_output_keys_are_unique():
    punctuation = built(native_id="9", artist="???", title="!!!")
    fine = [built(native_id=str(i), artist=f"Artist {i}", title=f"Song {i}") for i in range(5)]
    stats: Counter[str] = Counter()
    kept = bd.dedupe_rows([punctuation, *fine], stats)
    assert stats["unusable_key_dropped"] == 1
    keys = [dedup_key(k.row.artist, k.row.title) for k in kept]
    assert len(keys) == len(set(keys)) == 5


def test_trim_to_max_keeps_groups_balanced_and_preserves_order():
    rows = [
        built(native_id=str(i), artist=f"A{i}", title=f"T{i}", genre=genre)
        for i, genre in enumerate(["rock"] * 6 + ["jazz"] * 2)
    ]
    kept = bd.trim_to_max(rows, 4)
    assert len(kept) == 4
    assert Counter(k.genre for k in kept) == {"rock": 2, "jazz": 2}
    assert [k.row.dataset_id for k in kept] == sorted(
        (k.row.dataset_id for k in kept), key=lambda i: int(i[2:])
    )
    assert bd.trim_to_max(rows, 50) == rows


# --- atomic write and backup -------------------------------------------------


def _sample_rows(n: int = 5) -> list[bd.BuiltRow]:
    return [
        built(native_id=str(i), artist=f"Artist {i}", title=f"Song {i}", tempo=90.0 + i)
        for i in range(n)
    ]


def test_write_atomic_creates_a_file_the_loader_accepts(tmp_path):
    out = tmp_path / "local" / "dataset.csv"
    rows = _sample_rows()
    bd.write_atomic(out, rows)
    assert list(csv.DictReader(out.open(encoding="utf-8")))[0].keys() == set(bd.CSV_COLUMNS)
    loaded = load_dataset(out)
    assert [r.dataset_id for r in loaded] == [b.row.dataset_id for b in rows]
    assert len(FeatureIndex.from_rows(loaded)) == len(rows)
    assert [p.name for p in out.parent.iterdir()] == ["dataset.csv"]  # no temp left


def test_write_atomic_replaces_an_existing_file_in_one_step(tmp_path):
    out = tmp_path / "dataset.csv"
    out.write_text("old", encoding="utf-8")
    bd.write_atomic(out, _sample_rows(3))
    assert len(load_dataset(out)) == 3


def test_write_atomic_leaves_the_target_untouched_when_verification_fails(tmp_path):
    out = tmp_path / "dataset.csv"
    out.write_text("keep me", encoding="utf-8")
    broken = _sample_rows(2)
    # Two rows with the same key: the loader index sees an ambiguous key.
    clash = built(native_id="7", artist="Artist 0", title="Song 0")
    with pytest.raises(bd.VerificationError):
        bd.write_atomic(out, [*broken, clash])
    assert out.read_text(encoding="utf-8") == "keep me"
    assert [p.name for p in tmp_path.iterdir()] == ["dataset.csv"]


def test_backup_copies_a_hand_made_file_once_and_never_overwrites(tmp_path):
    out = tmp_path / "dataset.csv"
    out.write_text("track_id,artist,title,energy,valence,tempo\nm1,A,B,.5,.5,100\n", encoding="utf-8")
    backup = bd.backup_existing(out)
    assert backup == tmp_path / bd.MANUAL_BACKUP_NAME
    assert backup.read_text(encoding="utf-8") == out.read_text(encoding="utf-8")

    backup.write_text("precious", encoding="utf-8")
    out.write_text("track_id,artist,title,energy,valence,tempo\nm9,X,Y,.1,.1,90\n", encoding="utf-8")
    assert bd.backup_existing(out) is None
    assert backup.read_text(encoding="utf-8") == "precious"


def test_backup_skips_missing_files_and_previous_generated_output(tmp_path):
    out = tmp_path / "dataset.csv"
    assert bd.backup_existing(out) is None
    bd.write_atomic(out, _sample_rows(2))  # has the feature_source column
    assert bd.backup_existing(out) is None
    assert not (tmp_path / bd.MANUAL_BACKUP_NAME).exists()


# --- http helpers ------------------------------------------------------------


def test_backoff_delay_is_exponential_capped_and_honours_retry_after():
    assert [bd.backoff_delay(n) for n in range(4)] == [1.0, 2.0, 4.0, 8.0]
    assert bd.backoff_delay(20) == bd.BACKOFF_CAP_SEC
    assert bd.backoff_delay(0, retry_after=3) == 3
    assert bd.backoff_delay(0, retry_after=999) == bd.BACKOFF_CAP_SEC


def test_safe_url_drops_the_query_string():
    assert bd.safe_url("https://x.test/a/b?token=SECRET&x=1") == "https://x.test/a/b"


async def test_rate_limiter_blocks_the_call_over_the_limit():
    now = [0.0]
    slept: list[float] = []

    async def fake_sleep(seconds: float) -> None:
        slept.append(seconds)
        now[0] += seconds

    limiter = bd.RateLimiter(3, 5.0, clock=lambda: now[0], sleep=fake_sleep)
    for _ in range(3):
        await limiter.acquire()
    assert slept == []
    await limiter.acquire()  # fourth call within the window must wait
    assert slept == [5.0]


def _fetcher(handler, stats, sleeps):
    async def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return client, bd.Fetcher(client, name="t", stats=stats, sleep=fake_sleep)


async def test_fetcher_retries_429_5xx_and_deezer_quota_error_then_succeeds():
    replies = iter(
        [
            httpx.Response(429, headers={"Retry-After": "2"}),
            httpx.Response(503),
            httpx.Response(200, json={"error": {"code": 4, "message": "Quota limit exceeded"}}),
            httpx.Response(200, json={"ok": True}),
        ]
    )
    stats: Counter[str] = Counter()
    sleeps: list[float] = []
    client, fetcher = _fetcher(lambda request: next(replies), stats, sleeps)
    async with client:
        assert await fetcher.get_json("https://api.example/x") == {"ok": True}
    assert sleeps == [2.0, 2.0, 4.0]  # Retry-After, then exponential from attempt 1
    assert stats["t_retries"] == 3 and stats["t_failed_requests"] == 0


async def test_fetcher_gives_up_after_the_retry_budget_and_returns_none():
    stats: Counter[str] = Counter()
    sleeps: list[float] = []
    client, fetcher = _fetcher(lambda request: httpx.Response(500), stats, sleeps)
    async with client:
        assert await fetcher.get_json("https://api.example/x") is None
    assert len(sleeps) == bd.MAX_RETRIES
    assert stats["t_failed_requests"] == 1


async def test_fetcher_does_not_retry_client_errors_or_no_data_errors():
    stats: Counter[str] = Counter()
    sleeps: list[float] = []
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if request.url.path == "/gone":
            return httpx.Response(404)
        return httpx.Response(200, json={"error": {"code": 800}})

    client, fetcher = _fetcher(handler, stats, sleeps)
    async with client:
        assert await fetcher.get_json("https://api.example/gone") is None
        assert await fetcher.get_json("https://api.example/nodata") is None
    assert calls == ["/gone", "/nodata"] and sleeps == []


async def test_fetcher_retries_transport_errors():
    attempts = []

    def handler(request: httpx.Request) -> httpx.Response:
        attempts.append(1)
        if len(attempts) < 3:
            raise httpx.ConnectTimeout("slow")
        return httpx.Response(200, json={"ok": 1})

    stats: Counter[str] = Counter()
    sleeps: list[float] = []
    client, fetcher = _fetcher(handler, stats, sleeps)
    async with client:
        assert await fetcher.get_json("https://api.example/x") == {"ok": 1}
    assert len(attempts) == 3


def test_per_genre_cap_and_spread_order_are_deterministic():
    assert bd.per_genre_cap(400, 0.75, 12) == 28
    assert bd.per_genre_cap(400, 0.25, 12) == 10
    items = [{"id": i} for i in range(50)]
    assert bd.spread_order(items, lambda t: t["id"]) == bd.spread_order(
        list(reversed(items)), lambda t: t["id"]
    )


def test_dataset_row_import_is_the_loader_schema():
    # The script must validate with the same class the loader uses.
    assert bd.DatasetRow is DatasetRow


# --- output is unchanged by moving the heuristics to app/dataset/heuristics ---

# Captured from the builder before the heuristics moved out of it.
GOLDEN_ROWS = [
    (
        bd.Candidate(
            "deezer", "3135556", "Daft Punk", "Harder, Better, Faster, Stronger",
            "electronic", 123.4, "deezer_bpm", 226, 810329.0, gain=-12.4,
        ),
        {"energy": "0.591", "valence": "0.499", "danceability": "0.760", "tempo": "123.4"},
    ),
    (
        bd.Candidate(
            "audius", "3AMEjOV", "artikko", "aloe vera", "electronic",
            151.0, "audius_bpm", 211, 369.0, mood="fiery", mode="minor",
        ),
        {"energy": "0.915", "valence": "0.531", "danceability": "0.612", "tempo": "151.0"},
    ),
    (
        bd.Candidate(
            "deezer", "99", "Some Jazz", "Blue", "jazz",
            76.0, "deezer_bpm_halved", 300, 1000.0,
        ),
        {"energy": "0.276", "valence": "0.440", "danceability": "0.453", "tempo": "76.0"},
    ),
    (
        bd.Candidate(
            "audius", "77", "X", "Y", "unknown-genre",
            110.0, "audius_bpm", 100, None, mood="melancholy", mode="major",
        ),
        {"energy": "0.356", "valence": "0.312", "danceability": "0.659", "tempo": "110.0"},
    ),
]


@pytest.mark.parametrize(("candidate", "expected"), GOLDEN_ROWS)
def test_builder_output_matches_the_pre_move_golden_values(candidate, expected):
    cells = bd.map_candidate(candidate, 42)
    assert {key: cells[key] for key in expected} == expected


def test_a_full_builder_row_is_byte_identical_to_before_the_move():
    cells = bd.map_candidate(GOLDEN_ROWS[1][0], 42)
    assert cells == {
        "track_id": "au3AMEjOV",
        "artist": "artikko",
        "title": "aloe vera",
        "energy": "0.915",
        "valence": "0.531",
        "tempo": "151.0",
        "danceability": "0.612",
        "tags": "electronic|fiery",
        "duration_sec": "211",
        "popularity": "42",
        "feature_source": (
            "tempo:audius_bpm;energy:heuristic;valence:heuristic;"
            "danceability:heuristic;popularity:audius_play_count;model:heuristic_v1"
        ),
    }


def test_the_builder_shares_the_heuristic_tables_with_the_engine_module():
    from app.dataset import heuristics

    assert bd.GENRE_PRIORS is heuristics.GENRE_PRIORS
    assert bd.GENRE_BPM_RANGE is heuristics.GENRE_BPM_RANGE
    assert bd.MOOD_ENERGY_DELTA is heuristics.MOOD_ENERGY_DELTA
    assert bd.estimate_energy is heuristics.estimate_energy


# --- per-genre limits and the --max bound -------------------------------------


def test_per_genre_flags_default_to_the_derived_cap():
    args = bd.parse_args([])
    assert args.per_genre_deezer is None
    assert args.per_genre_audius is None
    assert (args.target, args.max_rows) == (400, 500)


def test_per_genre_flags_are_parsed():
    args = bd.parse_args(
        ["--target", "1000", "--max", "1200", "--per-genre-deezer", "75", "--per-genre-audius", "20"]
    )
    assert (args.target, args.max_rows) == (1000, 1200)
    assert (args.per_genre_deezer, args.per_genre_audius) == (75, 20)


@pytest.mark.parametrize("flag", ["--per-genre-deezer", "--per-genre-audius"])
@pytest.mark.parametrize("value", ["0", "-3", "x"])
def test_per_genre_flags_reject_non_positive_values(flag, value):
    with pytest.raises(SystemExit):
        bd.parse_args([flag, value])


def test_max_accepts_the_upper_bound_and_rejects_more():
    assert bd.MAX_ROWS_LIMIT == 1500
    assert bd.parse_args(["--max", "1500"]).max_rows == 1500
    assert bd.parse_args(["--target", "1500", "--max", "1500"]).target == 1500
    with pytest.raises(SystemExit):
        bd.parse_args(["--max", "1501"])
    with pytest.raises(SystemExit):
        bd.parse_args(["--target", "100", "--max", "50"])


class GenreFetcher:
    """Fake Deezer and Audius answers with many tracks per genre, each by its own artist."""

    def __init__(self, per_chart: int = 40):
        self.per_chart = per_chart

    async def get_json(self, url, params=None):
        if url.endswith("/genre"):
            return {"data": []}
        if "/chart/" in url:
            gid = int(url.split("/chart/")[1].split("/")[0])
            return {"data": [self._deezer(gid, i) for i in range(self.per_chart)]}
        if "/track/" in url:
            native = int(url.rsplit("/", 1)[1])
            return {**self._deezer(native // 1000, native % 1000), "readable": True, "bpm": 120.0}
        genre = params["genre"]
        return {
            "data": [
                {
                    **AUDIUS_ITEM,
                    "id": f"{genre}-{i}",
                    "title": f"Song {genre} {i}",
                    "genre": genre,
                    "user": {"name": f"Audius {genre} {i}"},
                }
                for i in range(self.per_chart)
            ]
        }

    @staticmethod
    def _deezer(gid: int, i: int) -> dict:
        return {
            "id": gid * 1000 + i,
            "title": f"Song {gid} {i}",
            "duration": 200,
            "rank": 1000 + i,
            "artist": {"id": gid * 1000 + i, "name": f"Artist {gid} {i}"},
        }


def per_genre_counts(candidates) -> Counter[str]:
    return Counter(c.genre for c in candidates)


async def test_deezer_per_genre_flag_sets_the_cap():
    out = await bd.collect_deezer(GenreFetcher(), 400, "skip", Counter(), per_genre=3)
    counts = per_genre_counts(out)
    assert set(counts.values()) == {3}
    assert len(counts) == len(bd.DEEZER_GENRES)


async def test_deezer_default_cap_is_unchanged():
    out = await bd.collect_deezer(GenreFetcher(), 400, "skip", Counter())
    cap = bd.per_genre_cap(400, bd.DEEZER_SHARE, len(bd.DEEZER_GENRES))
    assert cap == 28
    assert set(per_genre_counts(out).values()) == {cap}


async def test_deezer_per_genre_flag_can_exceed_the_default_cap():
    out = await bd.collect_deezer(GenreFetcher(), 400, "skip", Counter(), per_genre=35)
    assert set(per_genre_counts(out).values()) == {35}


async def test_audius_per_genre_flag_sets_the_cap():
    out = await bd.collect_audius(GenreFetcher(), 400, "skip", Counter(), per_genre=4)
    counts = per_genre_counts(out)
    assert set(counts.values()) == {4}
    assert len(counts) == len(set(bd.AUDIUS_GENRES.values()))


async def test_audius_default_cap_is_unchanged():
    out = await bd.collect_audius(GenreFetcher(), 400, "skip", Counter())
    cap = bd.per_genre_cap(400, 1 - bd.DEEZER_SHARE, len(bd.AUDIUS_GENRES))
    assert cap == 10
    assert set(per_genre_counts(out).values()) == {cap}


async def test_run_passes_the_per_genre_flags_to_the_collectors(monkeypatch):
    seen: dict[str, object] = {}

    async def fake_deezer(fetcher, target, fallback, stats, max_duration, per_genre):
        seen["deezer"] = (target, per_genre)
        return []

    async def fake_audius(fetcher, target, fallback, stats, max_duration, per_genre):
        seen["audius"] = (target, per_genre)
        return []

    monkeypatch.setattr(bd, "collect_deezer", fake_deezer)
    monkeypatch.setattr(bd, "collect_audius", fake_audius)
    args = bd.parse_args(
        ["--dry-run", "--target", "1000", "--max", "1200",
         "--per-genre-deezer", "75", "--per-genre-audius", "20"]
    )
    assert await bd.run(args) == 1  # nothing collected, nothing written
    assert seen == {"deezer": (1000, 75), "audius": (1000, 20)}
