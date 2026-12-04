import pytest
from helpers import FIXTURES

from app.dataset import DatasetRow, FeatureIndex, load_dataset
from app.models.track import (
    AudioFeatures,
    Playback,
    PlaybackType,
    Source,
    Track,
    make_track_id,
)
from app.recommender import VectorIndex
from app.recommender.engine import (
    Intent,
    ProfileCounts,
    SideBCandidate,
    SideBResult,
    _plot_twist_target,
    _Profile,
    recommend_side_b,
)
from app.recommender.index import artist_key
from app.recommender.vectors import make_vector

SAMPLE = FIXTURES / "dataset_sample.csv"


def track(artist: str, title: str, features: AudioFeatures | None = None, n: str = "1") -> Track:
    return Track(
        track_id=make_track_id(Source.DEEZER, f"{artist}-{title}-{n}".replace(" ", "")),
        source=Source.DEEZER,
        title=title,
        artist=artist,
        duration_sec=200,
        playback=Playback(type=PlaybackType.PREVIEW, url="https://cdn.example.com/a.mp3"),
        audio_features=features,
    )


def features(energy=0.5, valence=0.5, tempo=130.0) -> AudioFeatures:
    return AudioFeatures(energy=energy, valence=valence, tempo=tempo)


def drow(dataset_id: str, artist: str | None = None, **overrides) -> DatasetRow:
    data = {
        "dataset_id": dataset_id,
        "artist": artist or f"Artist {dataset_id}",
        "title": f"Title {dataset_id}",
        "energy": 0.5,
        "valence": 0.5,
        "tempo": 130.0,
        "danceability": 0.5,
    }
    data.update(overrides)
    return DatasetRow(**data)


def engine(rows):
    return VectorIndex.from_rows(rows), FeatureIndex.from_rows(rows)


def ids(result: SideBResult) -> list[str]:
    return [entry.row.dataset_id for entry in result.entries]


def run(side_a, intent, rows, limit=20):
    vector_index, feature_index = engine(rows)
    return recommend_side_b(side_a, intent, vector_index, feature_index, limit=limit)


def top_by_score(result: SideBResult) -> list[str]:
    """Selected rows in ranking order (BPM smoothing reorders `entries`)."""
    ranked = sorted(result.entries, key=lambda e: (e.score, e.row.dataset_id))
    return [e.row.dataset_id for e in ranked]


@pytest.fixture(scope="module")
def sample_rows() -> list[DatasetRow]:
    return load_dataset(SAMPLE)


@pytest.fixture(scope="module")
def untagged_rows(sample_rows) -> list[DatasetRow]:
    """The fixture without tags: no genre info, so genre re-ranking is off.

    The pinned rankings below predate genre tiers. They must come out the same
    whenever the Side A has no genres.
    """
    return [row.model_copy(update={"tags": []}) for row in sample_rows]


# Side A made of dataset rows ds1, ds14 and ds20 (features come from the dataset).
@pytest.fixture
def side_a() -> list[Track]:
    return [
        track("Velvet Comet", "Glass Hours"),
        track("Quartz Avenue", "Pulse Garden"),
        track("Midnight Arcade", "Coin Slot"),
    ]


# --- contract -------------------------------------------------------------


def test_intent_values_match_the_design():
    assert [i.value for i in Intent] == ["SAME_VIBE", "DEEP_CUT_DISCOVERY", "PLOT_TWIST"]


def test_result_shape_on_the_fixture(sample_rows, side_a):
    result = run(side_a, Intent.SAME_VIBE, sample_rows, limit=5)
    assert isinstance(result, SideBResult)
    assert result.intent is Intent.SAME_VIBE
    assert result.reason is None
    assert all(isinstance(e, SideBCandidate) for e in result.entries)
    assert set(result.profile) == {"energy", "valence", "tempo"}
    assert result.profile["energy"] == pytest.approx((0.82 + 0.88 + 0.84) / 3)
    assert result.profile["tempo"] == pytest.approx((124 + 138 + 128) / 3)


def test_intent_can_be_given_as_its_string_value(sample_rows, side_a):
    vector_index, feature_index = engine(sample_rows)
    result = recommend_side_b(side_a, "SAME_VIBE", vector_index, feature_index, limit=3)
    assert result.intent is Intent.SAME_VIBE


# --- strategies on the fixture --------------------------------------------


def test_same_vibe_on_the_fixture(untagged_rows, side_a):
    result = run(side_a, Intent.SAME_VIBE, untagged_rows, limit=8)
    # Selected by distance, then ordered by BPM from Side A's last tempo (128).
    assert ids(result) == ["ds10", "ds9", "ds5", "ds6", "ds26", "ds13", "ds28", "ds3"]
    assert top_by_score(result) == ["ds9", "ds3", "ds10", "ds26", "ds28", "ds5", "ds6", "ds13"]


def test_deep_cut_on_the_fixture(untagged_rows, side_a):
    result = run(side_a, Intent.DEEP_CUT_DISCOVERY, untagged_rows, limit=8)
    assert ids(result) == ["ds28", "ds5", "ds25", "ds26", "ds30", "ds18", "ds19", "ds13"]
    assert top_by_score(result) == ["ds26", "ds28", "ds5", "ds19", "ds25", "ds18", "ds30", "ds13"]


def test_plot_twist_on_the_fixture(sample_rows, side_a):
    result = run(side_a, Intent.PLOT_TWIST, sample_rows, limit=8)
    assert ids(result) == ["ds32", "ds31", "ds16", "ds15", "ds24", "ds2", "ds27", "ds4"]
    assert top_by_score(result) == ["ds32", "ds31", "ds15", "ds16", "ds24", "ds4", "ds27", "ds2"]
    assert_contrast(result)


@pytest.mark.parametrize("intent", list(Intent))
def test_results_are_deterministic(sample_rows, side_a, intent):
    first = run(side_a, intent, sample_rows, limit=10)
    second = run(side_a, intent, list(reversed(sample_rows)), limit=10)
    assert ids(first) == ids(second)
    assert [e.score for e in first.entries] == [e.score for e in second.entries]


@pytest.mark.parametrize("limit", [1, 5, 10])
@pytest.mark.parametrize("intent", list(Intent))
def test_limit_is_respected(sample_rows, side_a, intent, limit):
    assert len(run(side_a, intent, sample_rows, limit=limit).entries) == limit


def test_limit_larger_than_what_is_available_returns_what_exists(sample_rows, side_a):
    result = run(side_a, Intent.SAME_VIBE, sample_rows, limit=500)
    # 32 rows, 3 excluded as Side A (29 left), then at most 2 per artist:
    # Velvet Comet and Nova Tide each lose their third row.
    assert len(result.entries) == 27
    assert result.reason is None


def test_zero_limit_returns_no_entries_but_a_profile(sample_rows, side_a):
    result = run(side_a, Intent.SAME_VIBE, sample_rows, limit=0)
    assert result.entries == []
    assert result.profile is not None
    assert result.reason is None


def test_small_pool_is_widened_when_exclusions_starve_it():
    # 4 near rows share one artist (cap 2) and 3 far rows are the only others.
    rows = [drow(f"n{i}", "Same Artist", energy=0.5) for i in range(4)] + [
        drow(f"f{i}", energy=0.9, valence=0.9) for i in range(3)
    ]
    result = run([track("Someone", "Else", features())], Intent.SAME_VIBE, rows, limit=4)
    assert len(result.entries) == 4
    assert sum(1 for i in ids(result) if i.startswith("n")) == 2


# --- exclusions -----------------------------------------------------------


@pytest.mark.parametrize("intent", list(Intent))
def test_side_a_rows_are_never_recommended(sample_rows, side_a, intent):
    result = run(side_a, intent, sample_rows, limit=40)
    assert not {"ds1", "ds14", "ds20"} & set(ids(result))


def test_side_a_exclusion_uses_normalized_artist_and_title(sample_rows):
    side_a = [
        track("QUARTZ  AVENUE", "static bloom - Remastered 2020"),
        track("Velvet Comet", "Glass Hours (feat. Someone)"),
    ]
    result = run(side_a, Intent.SAME_VIBE, sample_rows, limit=40)
    assert "ds3" not in ids(result)
    assert "ds1" not in ids(result)


def test_side_a_exclusion_covers_every_row_sharing_the_key(sample_rows):
    # ds5 and ds6 share one normalized key, so both are Side A.
    result = run([track("Marble Echo", "Paper Moons")], Intent.SAME_VIBE, sample_rows, limit=40)
    assert not {"ds5", "ds6"} & set(ids(result))
    # The key is ambiguous, so there is no exact match, but the artist's rows
    # still give an estimate: the profile does not need another track.
    assert result.reason is None
    assert result.counts == ProfileCounts(artist=1)


def test_side_a_track_with_own_features_is_excluded_even_without_a_dataset_match():
    rows = [drow("a"), drow("b")]
    side_a = [track("Artist a", "Title a", features())]
    assert ids(run(side_a, Intent.SAME_VIBE, rows)) == ["b"]


# --- Deep Cut -------------------------------------------------------------


def test_deep_cut_excludes_every_side_a_artist(sample_rows, side_a):
    result = run(side_a, Intent.DEEP_CUT_DISCOVERY, sample_rows, limit=40)
    artists = {e.row.artist for e in result.entries}
    assert not artists & {"Velvet Comet", "Quartz Avenue", "Midnight Arcade"}


def test_deep_cut_artist_exclusion_ignores_case_and_punctuation():
    rows = [drow("a", "The Band!"), drow("b", "Other Act")]
    side_a = [track("the band", "Another Song", features())]
    assert ids(run(side_a, Intent.DEEP_CUT_DISCOVERY, rows)) == ["b"]
    # Same Vibe keeps the artist.
    assert set(ids(run(side_a, Intent.SAME_VIBE, rows))) == {"a", "b"}


def test_deep_cut_prefers_lower_popularity_at_equal_distance():
    rows = [drow("hit", popularity=90), drow("gem", popularity=10), drow("mid", popularity=50)]
    result = run([track("Side", "A", features())], Intent.DEEP_CUT_DISCOVERY, rows)
    assert ids(result) == ["gem", "mid", "hit"]
    penalties = [(e.score - 0.0) / 0.15 for e in result.entries]
    assert penalties == pytest.approx([0.1, 0.5, 0.9], abs=1e-4)


def test_deep_cut_popularity_can_outweigh_a_small_distance_gap():
    rows = [
        drow("close_hit", energy=0.5, popularity=100),
        drow("farther_gem", energy=0.55, popularity=0),
    ]
    result = run([track("Side", "A", features())], Intent.DEEP_CUT_DISCOVERY, rows)
    assert ids(result) == ["farther_gem", "close_hit"]


def test_deep_cut_without_popularity_penalizes_prolific_artists():
    rows = [drow(f"p{i}", "Prolific") for i in range(3)] + [drow("rare", "Rare Act")]
    result = run([track("Side", "A", features())], Intent.DEEP_CUT_DISCOVERY, rows)
    # One track per artist, and the artist with fewer rows wins.
    assert ids(result) == ["rare", "p0"]
    assert result.entries[0].score == pytest.approx(0.15 * (1 / 3), abs=1e-4)
    assert result.entries[1].score == pytest.approx(0.15 * 1.0, abs=1e-4)


def test_deep_cut_searches_a_pool_of_at_least_ten_times_the_limit():
    # The best Deep Cut is 10th by distance: outside a pool of `limit`=1, inside `limit * 10`.
    rows = [drow(f"c{i:02d}", energy=0.5 + i * 0.001, popularity=100) for i in range(9)]
    rows.append(drow("gem", energy=0.55, popularity=0))
    result = run([track("Side", "A", features())], Intent.DEEP_CUT_DISCOVERY, rows, limit=1)
    assert ids(result) == ["gem"]


# --- Plot Twist -----------------------------------------------------------


def assert_contrast(result: SideBResult, minimum: float = 0.3) -> None:
    """Every entry differs from the profile valence by at least `minimum`."""
    assert result.profile is not None
    for entry in result.entries:
        contrast = abs(entry.row.valence - result.profile["valence"])
        assert contrast >= minimum - 1e-9, entry.row.dataset_id


def valence_rows():
    return [drow(f"v{int(v * 10)}", valence=v) for v in (0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0)]


@pytest.mark.parametrize(
    "side_a_valence,expected_best",
    [
        (0.9, "v1"),  # plain flip, contrast already large
        (0.1, "v9"),  # plain flip upward
        (0.65, "v3"),  # flip would be 0.35 (contrast 0.30), so exactly at the limit
        (0.6, "v3"),  # flip 0.4 is too close: push down to 0.3
        (0.4, "v7"),  # flip 0.6 is too close: push up to 0.7
        (0.5, "v8"),  # flip 0.5 has no contrast: push up to 0.8
    ],
)
def test_plot_twist_valence_target_and_minimum_contrast(side_a_valence, expected_best):
    side_a = [track("Side", "A", features(valence=side_a_valence))]
    result = run(side_a, Intent.PLOT_TWIST, valence_rows(), limit=1)
    assert ids(result) == [expected_best]
    contrast = abs(result.entries[0].row.valence - side_a_valence)
    assert contrast >= 0.3 - 1e-9


def test_plot_twist_keeps_energy_tempo_and_danceability():
    rows = [
        drow("same_energy", energy=0.7, valence=0.2, tempo=130.0),
        drow("other_energy", energy=0.2, valence=0.2, tempo=130.0),
        drow("other_tempo", energy=0.7, valence=0.2, tempo=70.0),
    ]
    side_a = [track("Side", "A", features(energy=0.7, valence=0.8))]
    assert ids(run(side_a, Intent.PLOT_TWIST, rows))[0] == "same_energy"


def test_plot_twist_clamps_the_target_to_the_unit_range():
    rows = [drow("low", valence=0.0), drow("high", valence=1.0)]
    side_a = [track("Side", "A", features(valence=1.0))]
    assert ids(run(side_a, Intent.PLOT_TWIST, rows))[0] == "low"


@pytest.mark.parametrize("side_a_valence", [0.05, 0.3, 0.4, 0.5, 0.6, 0.65, 0.9])
def test_plot_twist_never_returns_a_candidate_below_the_minimum_contrast(side_a_valence):
    side_a = [track("Side", "A", features(valence=side_a_valence))]
    result = run(side_a, Intent.PLOT_TWIST, valence_rows(), limit=11)
    assert result.entries
    assert_contrast(result)


def test_plot_twist_returns_fewer_than_limit_instead_of_relaxing_the_filter():
    # Profile valence 0.5: only v0, v1, v2 (<= 0.2) and v8, v9, v10 (>= 0.8)
    # are 0.3 away. Asking for 8 must not pull in v3..v7.
    side_a = [track("Side", "A", features(valence=0.5))]
    result = run(side_a, Intent.PLOT_TWIST, valence_rows(), limit=8)
    assert sorted(ids(result)) == ["v0", "v1", "v10", "v2", "v8", "v9"]
    assert_contrast(result)


def test_plot_twist_with_no_candidate_far_enough_is_empty():
    rows = [drow(f"n{i}", valence=0.5 + i * 0.01) for i in range(5)]
    result = run([track("Side", "A", features(valence=0.5))], Intent.PLOT_TWIST, rows, limit=3)
    assert result.entries == []
    assert result.reason is None
    assert result.profile is not None


def test_plot_twist_filter_is_not_applied_to_other_intents():
    side_a = [track("Side", "A", features(valence=0.5))]
    assert len(run(side_a, Intent.SAME_VIBE, valence_rows(), limit=8).entries) == 8


def make_profile(valence: float) -> _Profile:
    vector = make_vector(0.7, valence, 150.0, 0.4)
    return _Profile(vector=vector, energy=0.7, valence=valence, tempo=150.0, last_tempo=150.0)


@pytest.mark.parametrize(
    "valence,expected",
    [(0.9, 0.1), (0.1, 0.9), (1.0, 0.0), (0.65, 0.35), (0.6, 0.3), (0.4, 0.7), (0.5, 0.8)],
)
def test_plot_twist_target_changes_only_the_valence(valence, expected):
    profile = make_profile(valence)
    before = profile.vector.copy()
    target = _plot_twist_target(profile)
    assert target[1] == pytest.approx(expected, abs=1e-6)
    for index in (0, 2, 3):
        assert target[index] == before[index]
    # The profile vector itself is untouched.
    assert profile.vector.tolist() == before.tolist()


# --- diversity ------------------------------------------------------------


def test_same_vibe_and_plot_twist_allow_two_tracks_per_artist(sample_rows, side_a):
    for intent in (Intent.SAME_VIBE, Intent.PLOT_TWIST):
        result = run(side_a, intent, sample_rows, limit=40)
        counts: dict[str, int] = {}
        for entry in result.entries:
            counts[entry.row.artist] = counts.get(entry.row.artist, 0) + 1
        assert max(counts.values()) == 2


def test_diversity_cap_keeps_the_best_two_of_an_artist():
    rows = [drow(f"a{i}", "Crowd", energy=0.5 + i * 0.01) for i in range(5)] + [
        drow("z", "Loner", energy=0.9)
    ]
    result = run([track("Side", "A", features())], Intent.SAME_VIBE, rows)
    assert ids(result) == ["a0", "a1", "z"]


def test_deep_cut_allows_one_track_per_artist(sample_rows, side_a):
    result = run(side_a, Intent.DEEP_CUT_DISCOVERY, sample_rows, limit=40)
    artists = [e.row.artist for e in result.entries]
    assert len(artists) == len(set(artists))
    assert len(artists) > 10


def test_artist_cap_ignores_case_and_punctuation():
    rows = [drow(f"a{i}", name) for i, name in enumerate(["The Band", "the band!", "THE BAND"])]
    result = run([track("Side", "A", features())], Intent.SAME_VIBE, rows)
    assert ids(result) == ["a0", "a1"]


# --- artist keys ----------------------------------------------------------


def test_artist_key_of_an_all_punctuation_name_does_not_crash_or_collide():
    assert artist_key("???") == "???"
    assert artist_key("???") != artist_key("!!!")
    assert artist_key("The Band!") == artist_key("the band")


def test_all_punctuation_artist_names_work_through_the_engine():
    rows = [drow("q", "???"), drow("b", "!!!"), drow("o", "Other Act")]
    side_a = [track("???", "Another Song", features())]
    # Deep Cut excludes the Side A artist "???" but not "!!!".
    assert set(ids(run(side_a, Intent.DEEP_CUT_DISCOVERY, rows))) == {"b", "o"}
    assert set(ids(run(side_a, Intent.SAME_VIBE, rows))) == {"q", "b", "o"}


# --- invalid input --------------------------------------------------------


def test_an_invalid_intent_raises_value_error():
    # Documents the current behavior: the engine does not swallow it.
    with pytest.raises(ValueError):
        Intent("NOT_AN_INTENT")
    vector_index, feature_index = engine([drow("a")])
    with pytest.raises(ValueError):
        recommend_side_b([track("Side", "A", features())], "NOT_AN_INTENT", vector_index, feature_index)


# --- Side A profile -------------------------------------------------------


def test_profile_prefers_the_track_audio_features_over_the_dataset(sample_rows):
    own = features(energy=0.1, valence=0.2, tempo=70.0)
    result = run([track("Velvet Comet", "Glass Hours", own)], Intent.SAME_VIBE, sample_rows, limit=3)
    assert result.profile == pytest.approx({"energy": 0.1, "valence": 0.2, "tempo": 70.0})


def test_profile_falls_back_to_the_dataset_row(sample_rows):
    result = run([track("Velvet Comet", "Glass Hours")], Intent.SAME_VIBE, sample_rows, limit=3)
    assert result.profile == pytest.approx({"energy": 0.82, "valence": 0.64, "tempo": 124.0})


def test_tracks_not_in_the_dataset_are_estimated_and_counted(sample_rows):
    side_a = [
        track("Velvet Comet", "Glass Hours"),
        track("Nobody", "Nothing"),  # no tags: default tier, contributes nothing
        track("Marble Echo", "Paper Moons"),  # ambiguous key: artist tier
    ]
    result = run(side_a, Intent.SAME_VIBE, sample_rows, limit=3)
    assert result.reason is None
    assert result.counts == ProfileCounts(exact=1, artist=1, default=1)
    # Weighted mean of the exact row (1.0) and the mean of the artist's rows (0.75).
    assert result.profile["energy"] == pytest.approx((0.82 + 0.75 * 0.65) / 1.75)
    assert result.profile["valence"] == pytest.approx((0.64 + 0.75 * 0.51) / 1.75)
    assert result.profile["tempo"] == pytest.approx((124.0 + 0.75 * 117.5) / 1.75)


def test_missing_danceability_in_side_a_uses_the_dataset_mean():
    rows = [drow("a", danceability=0.2), drow("b", danceability=0.6), drow("c", danceability=None)]
    # The Side A track carries no danceability, and its tempo matches every row.
    result = run([track("Side", "A", features())], Intent.SAME_VIBE, rows)
    # Row `c` is imputed with the mean 0.4, the same value as the profile.
    assert ids(result)[0] == "c"
    assert result.entries[0].score == pytest.approx(0.0, abs=1e-6)


def test_unmatched_tracks_no_longer_make_the_side_insufficient(sample_rows):
    side_a = [track("Nobody", "Nothing"), track("Also Nobody", "Nope")]
    result = run(side_a, Intent.SAME_VIBE, sample_rows)
    assert result.reason is None
    assert result.entries
    assert result.profile is not None
    assert result.counts == ProfileCounts(default=2)


def test_insufficient_features_returns_an_empty_result(sample_rows):
    # Nothing usable: a blank artist and title say nothing, whatever the dataset.
    side_a = [track(" ", " "), track("  ", "\t")]
    result = run(side_a, Intent.SAME_VIBE, sample_rows)
    assert result.entries == []
    assert result.profile is None
    assert result.reason == "insufficient_audio_features"
    assert result.counts == ProfileCounts(ignored=2)


@pytest.mark.parametrize("intent", list(Intent))
def test_empty_side_a_is_insufficient_features(sample_rows, intent):
    result = run([], intent, sample_rows)
    assert (result.entries, result.reason) == ([], "insufficient_audio_features")
    assert result.counts == ProfileCounts()


# --- profile counts ------------------------------------------------------


def counts(result: SideBResult) -> tuple[int, int, int]:
    """(exact, estimated, ignored)."""
    c = result.counts
    return c.exact, c.estimated, c.ignored


def test_counts_for_a_full_match(sample_rows, side_a):
    assert counts(run(side_a, Intent.SAME_VIBE, sample_rows)) == (3, 0, 0)


def test_counts_for_a_partial_match(sample_rows):
    side_a = [
        track("Velvet Comet", "Glass Hours"),  # dataset lookup
        track("Nobody", "Nothing"),
        track("Someone", "Else", features()),  # own features
        track("Also Nobody", "Nope"),
    ]
    result = run(side_a, Intent.SAME_VIBE, sample_rows, limit=3)
    assert counts(result) == (2, 2, 0)
    assert result.counts == ProfileCounts(exact=2, default=2)


def test_counts_for_insufficient_features(sample_rows):
    result = run([track(" ", " ")], Intent.SAME_VIBE, sample_rows)
    assert result.reason == "insufficient_audio_features"
    assert counts(result) == (0, 0, 1)


def test_counts_with_limit_zero(sample_rows):
    side_a = [track("Velvet Comet", "Glass Hours"), track("Nobody", "Nothing")]
    vector_index, feature_index = engine(sample_rows)
    result = recommend_side_b(side_a, Intent.SAME_VIBE, vector_index, feature_index, limit=0)
    assert counts(result) == (1, 1, 0)


def test_counts_without_smoothing(sample_rows):
    side_a = [track("Velvet Comet", "Glass Hours"), track("Nobody", "Nothing")]
    vector_index, feature_index = engine(sample_rows)
    result = recommend_side_b(
        side_a, Intent.SAME_VIBE, vector_index, feature_index, limit=3, smooth=False
    )
    assert counts(result) == (1, 1, 0)


@pytest.mark.parametrize("vector_index", [None, VectorIndex.from_rows([])])
def test_live_only_counts_exact_only_for_the_tracks_own_features(sample_rows, vector_index):
    # The dataset lookup is not used here: Velvet Comet is in the feature
    # index, but only the track that sent its own features is exact. The others
    # have no tags, so they are `default` (the static prior), not ignored.
    side_a = [
        track("Velvet Comet", "Glass Hours"),
        track("Someone", "Else", features()),
        track("Nobody", "Nothing"),
    ]
    feature_index = FeatureIndex.from_rows(sample_rows)
    result = recommend_side_b(side_a, Intent.SAME_VIBE, vector_index, feature_index)
    assert result.reason is None
    assert result.entries == []
    assert counts(result) == (1, 2, 0)
    assert result.counts == ProfileCounts(exact=1, default=2)
    assert result.profile is not None


@pytest.mark.parametrize("size", [1, 2, 5])
def test_counts_always_add_up_to_side_a(sample_rows, size):
    pool = [
        track("Velvet Comet", "Glass Hours"),
        track("Nobody", "Nothing"),
        track("Someone", "Else", features()),
        track("Also Nobody", "Nope"),
        track("Quartz Avenue", "Pulse Garden"),
    ]
    side_a = pool[:size]
    for vector_index in (VectorIndex.from_rows(sample_rows), None):
        result = recommend_side_b(
            side_a, Intent.SAME_VIBE, vector_index, FeatureIndex.from_rows(sample_rows)
        )
        assert sum(counts(result)) == size == result.counts.total


# --- missing dataset ------------------------------------------------------


@pytest.mark.parametrize("intent", list(Intent))
def test_vector_index_none_returns_a_profile_without_candidates(intent):
    side_a = [track("Side", "A", features())]
    result = recommend_side_b(side_a, intent, None, FeatureIndex.empty())
    assert result.entries == []
    assert result.reason is None
    assert result.intent is intent
    assert result.profile == {"energy": 0.5, "valence": 0.5, "tempo": 130.0}
    assert result.query_vector is not None


@pytest.mark.parametrize("intent", list(Intent))
def test_empty_vector_index_returns_a_profile_without_candidates(intent):
    side_a = [track("Side", "A", features())]
    result = recommend_side_b(side_a, intent, VectorIndex.from_rows([]), FeatureIndex.empty())
    assert result.entries == []
    assert result.reason is None
    assert result.profile == {"energy": 0.5, "valence": 0.5, "tempo": 130.0}


def test_live_only_has_no_usable_side_a_when_every_track_is_blank():
    blank = Track(
        track_id=make_track_id(Source.DEEZER, "blank"),
        source=Source.DEEZER,
        title=" ",
        artist=" ",
        duration_sec=200,
        playback=Playback(type=PlaybackType.PREVIEW, url="https://cdn.example.com/a.mp3"),
    )
    result = recommend_side_b([blank], Intent.SAME_VIBE, None, None)
    assert result.reason == "insufficient_audio_features"
    assert result.counts == ProfileCounts(ignored=1)


def test_feature_index_may_be_missing_when_tracks_carry_features():
    rows = [drow("a"), drow("b")]
    side_a = [track("Side", "A", features())]
    result = recommend_side_b(side_a, Intent.SAME_VIBE, VectorIndex.from_rows(rows), None)
    assert set(ids(result)) == {"a", "b"}


# --- smooth=False (used by POST /recommend-side-b) ----------------------------


def test_smooth_false_keeps_score_order_without_notes(untagged_rows, side_a):
    smoothed = run(side_a, Intent.SAME_VIBE, untagged_rows, limit=8)
    raw = recommend_side_b(
        side_a, Intent.SAME_VIBE, *engine(untagged_rows), limit=8, smooth=False
    )
    assert top_by_score(raw) == ids(raw)
    assert sorted(ids(raw)) == sorted(ids(smoothed))
    assert all(entry.explainability_note == "" for entry in raw.entries)
    assert all(entry.explainability_note for entry in smoothed.entries)


def test_smooth_defaults_to_true(sample_rows, side_a):
    default = run(side_a, Intent.SAME_VIBE, sample_rows, limit=8)
    explicit = recommend_side_b(
        side_a, Intent.SAME_VIBE, *engine(sample_rows), limit=8, smooth=True
    )
    assert default == explicit


def test_result_exposes_the_tempo_smoothing_starts_from():
    rows = [drow("r1", tempo=120.0), drow("r2", tempo=140.0)]
    side_a = [track("A", "One", features(tempo=100.0)), track("B", "Two", features(tempo=90.0))]
    for smooth in (True, False):
        result = recommend_side_b(side_a, Intent.SAME_VIBE, *engine(rows), smooth=smooth)
        assert result.last_tempo == 90.0


def test_last_tempo_is_none_without_a_profile():
    assert run([], Intent.SAME_VIBE, [drow("r1")]).last_tempo is None
