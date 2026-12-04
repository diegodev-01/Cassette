"""Genre-aware Side B: relations, Side A genre profile, buckets and tiered fill."""

import pytest

from app.dataset import DatasetRow, FeatureIndex
from app.dataset.heuristics import GENRE_PRIORS
from app.models.track import (
    AudioFeatures,
    Playback,
    PlaybackType,
    Source,
    Track,
    make_track_id,
)
from app.recommender import VectorIndex
from app.recommender.engine import Intent, SideBResult, recommend_side_b
from app.recommender.estimate import Tier, resolve_side_a_track, side_a_genres
from app.recommender.genres import (
    BUCKET_ORDER,
    GENRE_RELATIONS,
    Bucket,
    GenreMatch,
    GenreProfile,
)
from app.recommender.index import artist_key

# --- helpers ---------------------------------------------------------------------------------


def track(
    artist: str,
    title: str,
    tags: list[str] | None = None,
    features: AudioFeatures | None = None,
    n: str = "1",
) -> Track:
    return Track(
        track_id=make_track_id(Source.DEEZER, f"{artist}-{title}-{n}".replace(" ", "")),
        source=Source.DEEZER,
        title=title,
        artist=artist,
        duration_sec=200,
        playback=Playback(type=PlaybackType.PREVIEW, url="https://cdn.example.com/a.mp3"),
        tags=tags or [],
        audio_features=features,
    )


def feats(energy=0.9, valence=0.3, tempo=140.0) -> AudioFeatures:
    return AudioFeatures(energy=energy, valence=valence, tempo=tempo)


def metal_side_a() -> list[Track]:
    """One exact-tier metal track at the metal prior's mood."""
    return [track("Side Artist", "Side Song", ["Metal"], feats())]


def drow(dataset_id: str, tags: list[str], artist: str | None = None, **overrides) -> DatasetRow:
    data = {
        "dataset_id": dataset_id,
        "artist": artist or f"Artist {dataset_id}",
        "title": f"Title {dataset_id}",
        "energy": 0.9,
        "valence": 0.3,
        "tempo": 140.0,
        "danceability": 0.5,
        "tags": tags,
    }
    data.update(overrides)
    return DatasetRow(**data)


def run(side_a, intent, rows, limit=20, smooth=False) -> SideBResult:
    return recommend_side_b(
        side_a,
        intent,
        VectorIndex.from_rows(rows),
        FeatureIndex.from_rows(rows),
        limit=limit,
        smooth=smooth,
    )


def ids(result: SideBResult) -> list[str]:
    return [e.row.dataset_id for e in result.entries]


def buckets(result: SideBResult) -> list[Bucket | None]:
    assert all(e.match is not None for e in result.entries)
    return [e.match.bucket for e in result.entries]


def strip_tags(rows: list[DatasetRow]) -> list[DatasetRow]:
    return [r.model_copy(update={"tags": []}) for r in rows]


# --- relations -------------------------------------------------------------------------------


def test_relations_are_symmetric():
    for genre, others in GENRE_RELATIONS.items():
        for other in others:
            assert genre in GENRE_RELATIONS[other], (genre, other)


def test_relation_keys_and_values_are_prior_keys():
    for genre, others in GENRE_RELATIONS.items():
        assert genre in GENRE_PRIORS, genre
        assert others <= set(GENRE_PRIORS), genre


def test_no_genre_is_related_to_itself():
    assert all(genre not in others for genre, others in GENRE_RELATIONS.items())


@pytest.mark.parametrize(
    ("a", "b"),
    [
        ("metal", "rock"),
        ("rock", "alternative"),
        ("metal", "alternative"),
        ("hip-hop", "r&b"),
        ("r&b", "jazz"),
        ("folk", "acoustic"),
        ("ambient", "classical"),
        ("electronic", "pop"),
        ("latin", "reggae"),
        ("latin", "pop"),
    ],
)
def test_the_documented_pairs_are_related_both_ways(a, b):
    assert b in GENRE_RELATIONS[a]
    assert a in GENRE_RELATIONS[b]


def test_metal_is_not_related_to_electronic():
    assert "electronic" not in GENRE_RELATIONS["metal"]


# --- Side A genres by tier -------------------------------------------------------------------


@pytest.fixture
def band_rows() -> list[DatasetRow]:
    return [
        drow("b1", ["metal"], artist="The Band"),
        drow("b2", ["Rock", "gritty"], artist="The Band"),
        drow("o1", ["pop"], artist="Other"),
        drow("o2", ["pop"], artist="Another"),
    ]


def indexes(rows):
    return VectorIndex.from_rows(rows), FeatureIndex.from_rows(rows)


def test_vector_index_precomputes_row_and_artist_genres(band_rows):
    vector_index, _ = indexes(band_rows)
    assert vector_index.genres_at(0) == {"metal"}
    assert vector_index.genres_at(1) == {"rock"}
    assert vector_index.artist_genres(artist_key("The Band")) == {"metal", "rock"}
    assert vector_index.artist_genres("nobody") == frozenset()


def test_exact_genres_are_own_tags_plus_the_matched_row_tags(band_rows):
    vector_index, feature_index = indexes(band_rows)
    found = track("The Band", "Title b1", ["Alternative"])
    assert side_a_genres(found, Tier.EXACT, feature_index, vector_index) == {
        "metal",
        "alternative",
    }
    point = resolve_side_a_track(found, feature_index, vector_index)
    assert point.tier is Tier.EXACT
    assert point.genres == {"metal", "alternative"}


def test_exact_track_without_a_row_uses_its_own_tags(band_rows):
    vector_index, feature_index = indexes(band_rows)
    own = track("Nobody", "Song", ["Hip-Hop/Rap", "Energizing"], feats())
    point = resolve_side_a_track(own, feature_index, vector_index)
    assert point.tier is Tier.EXACT
    assert point.genres == {"hip-hop"}


def test_artist_genres_are_the_union_over_the_artist_rows(band_rows):
    vector_index, feature_index = indexes(band_rows)
    point = resolve_side_a_track(
        track("The Band", "Unknown Song", ["Jazz"]), feature_index, vector_index
    )
    assert point.tier is Tier.ARTIST
    # The track's own tags are not used by this tier.
    assert point.genres == {"metal", "rock"}


def test_artist_genres_follow_the_first_artist_fallback(band_rows):
    vector_index, feature_index = indexes(band_rows)
    point = resolve_side_a_track(
        track("The Band feat. Someone", "Unknown Song"), feature_index, vector_index
    )
    assert point.tier is Tier.ARTIST
    assert point.genres == {"metal", "rock"}


def test_genre_tier_genres_are_the_track_tags(band_rows):
    vector_index, feature_index = indexes(band_rows)
    point = resolve_side_a_track(
        track("Nobody", "Song", ["Dance", "Chill", "Energizing"]), feature_index, vector_index
    )
    assert point.tier is Tier.GENRE
    assert point.genres == {"electronic", "ambient"}


def test_default_tier_has_no_genres(band_rows):
    vector_index, feature_index = indexes(band_rows)
    point = resolve_side_a_track(track("Nobody", "Song"), feature_index, vector_index)
    assert point.tier is Tier.DEFAULT
    assert point.genres == frozenset()


def test_mood_only_tags_give_no_genres(band_rows):
    vector_index, feature_index = indexes(band_rows)
    point = resolve_side_a_track(
        track("Nobody", "Song", ["Energizing", "Gritty"]), feature_index, vector_index
    )
    assert point.tier is Tier.GENRE
    assert point.genres == frozenset()


# --- Side A genre profile --------------------------------------------------------------------


def profile_of(side_a, rows) -> GenreProfile:
    return run(side_a, Intent.SAME_VIBE, rows, limit=1).genre_profile


def test_profile_of_one_exact_track_is_that_genre(band_rows):
    profile = profile_of(metal_side_a(), band_rows)
    assert dict(profile.weights) == {"metal": 1.0}


def test_profile_weights_follow_the_tiers(band_rows):
    side_a = [
        track("Side Artist", "Side Song", ["Metal"], feats()),  # exact 1.0: metal
        track("Nobody", "Song", ["Pop"], n="2"),  # genre 0.5: pop
    ]
    profile = profile_of(side_a, band_rows)
    assert dict(profile.weights) == pytest.approx({"metal": 1.0 / 1.5, "pop": 0.5 / 1.5})
    assert sum(profile.weights.values()) == pytest.approx(1.0)


def test_artist_tier_weighs_075_and_splits_its_genres(band_rows):
    side_a = [
        track("The Band", "Unknown Song", n="2"),  # artist 0.75: metal + rock
        track("Side Artist", "Side Song", ["Pop"], feats()),  # exact 1.0: pop
    ]
    profile = profile_of(side_a, band_rows)
    total = 0.75 + 1.0
    assert dict(profile.weights) == pytest.approx(
        {"metal": 0.375 / total, "rock": 0.375 / total, "pop": 1.0 / total}
    )


def test_default_tier_contributes_no_genres(band_rows):
    with_default = [*metal_side_a(), track("Nobody", "Song", n="2")]
    assert dict(profile_of(with_default, band_rows).weights) == {"metal": 1.0}


def test_profile_is_empty_when_no_track_has_genres(band_rows):
    default_only = [track("Nobody", "Song")]
    no_tags = [track("Side Artist", "Side Song", features=feats())]
    mood_only = [track("Nobody", "Song", ["Gritty"])]
    for side_a in (default_only, no_tags, mood_only):
        profile = profile_of(side_a, band_rows)
        assert not profile
        assert dict(profile.weights) == {}


def test_profile_top_is_sorted_with_ties_by_name():
    profile = GenreProfile.from_tracks(
        [(frozenset({"rock"}), 1.0), (frozenset({"metal"}), 1.0), (frozenset({"pop"}), 0.5)]
    )
    assert [g for g, _ in profile.top()] == ["metal", "rock", "pop"]
    assert profile.top(2) == profile.top()[:2]
    assert profile.top_genre == "metal"


def test_profile_ignores_tracks_without_genres_or_weight():
    profile = GenreProfile.from_tracks(
        [(frozenset(), 1.0), (frozenset({"metal"}), 0.0)]
    )
    assert not profile
    assert profile.top_genre is None


# --- affinity and buckets --------------------------------------------------------------------

PROFILE = GenreProfile({"metal": 0.6, "pop": 0.4})


def match(genres, profile=PROFILE) -> GenreMatch:
    return profile.match(frozenset(genres))


def test_shared_genre_is_the_same_bucket_with_direct_affinity():
    result = match({"metal"})
    assert result.bucket is Bucket.SAME
    assert (result.genre, result.side_a_genre) == ("metal", "metal")
    assert result.affinity == pytest.approx(0.6)


def test_affinity_is_capped_at_one():
    result = match({"metal", "pop"})
    assert result.bucket is Bucket.SAME
    assert result.affinity == pytest.approx(1.0)


def test_same_main_genre_is_the_heaviest_shared_one():
    assert match({"pop", "metal", "jazz"}).genre == "metal"


def test_direct_and_related_add_up_inside_the_same_bucket():
    profile = GenreProfile({"metal": 0.5, "rock": 0.5})
    result = match({"metal"}, profile)
    # direct 0.5 + 0.5 * 0.5 (rock is related to metal and not shared)
    assert result.bucket is Bucket.SAME
    assert result.affinity == pytest.approx(0.75)


def test_related_genre_is_the_related_bucket_with_half_weight():
    result = match({"rock"})
    assert result.bucket is Bucket.RELATED
    assert (result.genre, result.side_a_genre) == ("rock", "metal")
    assert result.affinity == pytest.approx(0.3)


def test_related_sums_each_side_a_genre_once():
    profile = GenreProfile({"metal": 1.0})
    # Both rock and alternative are related to metal: metal counts once.
    result = match({"rock", "alternative"}, profile)
    assert result.bucket is Bucket.RELATED
    assert result.affinity == pytest.approx(0.5)


def test_related_names_the_heaviest_side_a_genre():
    result = match({"rock", "electronic"})
    # rock relates to metal (0.6), electronic to pop (0.4).
    assert (result.genre, result.side_a_genre) == ("rock", "metal")
    assert result.affinity == pytest.approx(0.5 * (0.6 + 0.4))


def test_unrelated_genre_is_the_other_bucket():
    result = match({"jazz"})
    assert result.bucket is Bucket.OTHER
    assert result.genre is None
    assert result.side_a_genre == "metal"
    assert result.affinity == 0.0


def test_a_candidate_without_genres_is_other():
    result = match(set())
    assert result.bucket is Bucket.OTHER
    assert result.affinity == 0.0


def test_bucket_order_is_same_related_other():
    assert sorted(Bucket, key=BUCKET_ORDER.__getitem__) == [
        Bucket.SAME,
        Bucket.RELATED,
        Bucket.OTHER,
    ]


# --- tiered fill (Same Vibe) -----------------------------------------------------------------


def tier_rows() -> list[DatasetRow]:
    return [
        # same: metal, but farther in mood
        drow("m1", ["metal"], energy=0.8, valence=0.4),
        drow("m2", ["metal"], energy=0.6, valence=0.5),
        # related: rock and alternative, closer than the metal rows
        drow("r1", ["rock"], energy=0.88, valence=0.32),
        drow("a1", ["alternative"], energy=0.85, valence=0.33),
        # other: electronic and jazz, the closest rows of all
        drow("e1", ["electronic"]),
        drow("j1", ["jazz"], energy=0.89, valence=0.31),
    ]


def test_a_closer_other_never_beats_a_same_candidate():
    result = run(metal_side_a(), Intent.SAME_VIBE, tier_rows(), limit=2)
    assert ids(result) == ["m1", "m2"]
    assert buckets(result) == [Bucket.SAME, Bucket.SAME]


def test_related_fills_before_other():
    result = run(metal_side_a(), Intent.SAME_VIBE, tier_rows(), limit=4)
    assert ids(result) == ["m1", "m2", "r1", "a1"]
    assert buckets(result) == [Bucket.SAME, Bucket.SAME, Bucket.RELATED, Bucket.RELATED]


def test_falls_back_to_other_when_the_higher_buckets_run_out():
    result = run(metal_side_a(), Intent.SAME_VIBE, tier_rows(), limit=20)
    assert ids(result) == ["m1", "m2", "r1", "a1", "e1", "j1"]
    assert buckets(result) == [Bucket.SAME] * 2 + [Bucket.RELATED] * 2 + [Bucket.OTHER] * 2


def test_inside_a_bucket_the_order_is_by_score_then_dataset_id():
    rows = [
        drow("m_far", ["metal"], energy=0.5),
        drow("m_b", ["metal"], energy=0.8),
        drow("m_a", ["metal"], energy=0.8),
    ]
    result = run(metal_side_a(), Intent.SAME_VIBE, rows, limit=3)
    assert ids(result) == ["m_a", "m_b", "m_far"]
    scores = [e.score for e in result.entries]
    assert scores[0] == scores[1] < scores[2]


def test_entries_expose_their_bucket_and_genre():
    result = run(metal_side_a(), Intent.SAME_VIBE, tier_rows(), limit=20)
    by_id = {e.row.dataset_id: e.match for e in result.entries}
    assert by_id["m1"].genre == "metal"
    assert (by_id["r1"].genre, by_id["r1"].side_a_genre) == ("rock", "metal")
    assert (by_id["e1"].bucket, by_id["e1"].genre, by_id["e1"].side_a_genre) == (
        Bucket.OTHER,
        None,
        "metal",
    )
    assert dict(result.genre_profile.weights) == {"metal": 1.0}


def test_artist_cap_applies_across_the_buckets():
    rows = [
        drow("m1", ["metal"], artist="Same Band", energy=0.8),
        drow("m2", ["metal"], artist="Same Band", energy=0.8),
        drow("r1", ["rock"], artist="Same Band", energy=0.8),
        drow("m3", ["metal"], energy=0.5),
    ]
    result = run(metal_side_a(), Intent.SAME_VIBE, rows, limit=4)
    assert ids(result) == ["m1", "m2", "m3"]


def test_side_a_rows_stay_excluded():
    rows = [
        drow("side", ["metal"], artist="Side Artist", title="Side Song"),
        drow("m1", ["metal"], energy=0.8),
    ]
    result = run(metal_side_a(), Intent.SAME_VIBE, rows, limit=5)
    assert ids(result) == ["m1"]


# --- pool ------------------------------------------------------------------------------------


def test_same_genre_rows_beyond_the_distance_pool_are_still_found():
    # 700 electronic rows sit closer than the 3 metal rows. The default pool
    # (limit * 20, at least 300) cannot reach the metal rows, so it must widen.
    rows = [drow(f"e{i:03}", ["electronic"], energy=0.9, valence=0.3 + i * 1e-5) for i in range(700)]
    rows += [drow(f"m{i}", ["metal"], energy=0.5, valence=0.6) for i in range(3)]
    result = run(metal_side_a(), Intent.SAME_VIBE, rows, limit=5)
    assert ids(result)[:3] == ["m0", "m1", "m2"]
    assert buckets(result)[:3] == [Bucket.SAME] * 3
    assert buckets(result)[3:] == [Bucket.OTHER] * 2


def test_a_same_bucket_that_fills_the_limit_does_not_need_the_whole_index():
    rows = [drow(f"m{i}", ["metal"], energy=0.9 - i * 1e-3) for i in range(30)]
    result = run(metal_side_a(), Intent.SAME_VIBE, rows, limit=5)
    assert buckets(result) == [Bucket.SAME] * 5


# --- Deep Cut --------------------------------------------------------------------------------


def test_deep_cut_keeps_artist_exclusion_and_popularity_penalty_inside_buckets():
    rows = [
        drow("side", ["metal"], artist="Side Artist", title="Another Song"),  # Side A artist
        drow("m_hit", ["metal"], energy=0.8, popularity=100),
        drow("m_deep", ["metal"], energy=0.8, popularity=0),
        drow("r_deep", ["rock"], popularity=0),  # closer, but related
        drow("e_deep", ["electronic"], popularity=0),  # closest, but other
    ]
    result = run(metal_side_a(), Intent.DEEP_CUT_DISCOVERY, rows, limit=10)
    assert ids(result) == ["m_deep", "m_hit", "r_deep", "e_deep"]
    assert buckets(result) == [Bucket.SAME, Bucket.SAME, Bucket.RELATED, Bucket.OTHER]
    assert "side" not in ids(result)
    # The score keeps the penalty: the popular row scores worse at equal distance.
    by_id = {e.row.dataset_id: e.score for e in result.entries}
    assert by_id["m_hit"] == pytest.approx(by_id["m_deep"] + 0.15)


def test_deep_cut_keeps_one_track_per_artist():
    rows = [
        drow("m1", ["metal"], artist="Dup", energy=0.8),
        drow("m2", ["metal"], artist="Dup", energy=0.8),
        drow("m3", ["metal"], energy=0.5),
        drow("e1", ["electronic"]),
    ]
    result = run(metal_side_a(), Intent.DEEP_CUT_DISCOVERY, rows, limit=10)
    assert ids(result) == ["m1", "m3", "e1"]


# --- Plot Twist ------------------------------------------------------------------------------


def test_plot_twist_ignores_genre():
    rows = [
        drow("e1", ["electronic"], valence=0.7),  # at the target
        drow("m1", ["metal"], valence=0.62),  # contrast ok, farther
        drow("r1", ["rock"], valence=0.3),  # no contrast: filtered
    ]
    tagged = run(metal_side_a(), Intent.PLOT_TWIST, rows, limit=10)
    plain = run(metal_side_a(), Intent.PLOT_TWIST, strip_tags(rows), limit=10)
    assert ids(tagged) == ids(plain) == ["e1", "m1"]
    assert [e.score for e in tagged.entries] == [e.score for e in plain.entries]
    assert buckets(tagged) == [None, None]


def test_plot_twist_keeps_its_pool_and_contrast_filter():
    rows = [drow(f"r{i}", ["metal"], valence=0.3) for i in range(5)]
    assert run(metal_side_a(), Intent.PLOT_TWIST, rows, limit=5).entries == []


def test_plot_twist_matches_carry_the_genres_to_compare():
    rows = [
        drow("e1", ["electronic"], valence=0.7),
        drow("m1", ["metal", "pop"], valence=0.65),
        drow("n1", [], valence=0.68),
    ]
    result = run(metal_side_a(), Intent.PLOT_TWIST, rows, limit=10)
    by_id = {e.row.dataset_id: e.match for e in result.entries}
    assert (by_id["e1"].genre, by_id["e1"].side_a_genre) == ("electronic", "metal")
    assert (by_id["m1"].genre, by_id["m1"].side_a_genre) == ("metal", "metal")
    assert (by_id["n1"].genre, by_id["n1"].side_a_genre) == (None, "metal")


# --- determinism and the empty profile -------------------------------------------------------


@pytest.mark.parametrize("intent", list(Intent))
def test_results_are_deterministic(intent):
    rows = tier_rows() + [drow(f"x{i}", ["metal"], energy=0.7, valence=0.45) for i in range(4)]
    first = run(metal_side_a(), intent, rows, limit=8)
    second = run(metal_side_a(), intent, list(reversed(rows)), limit=8)
    assert ids(first) == ids(second)
    assert [e.score for e in first.entries] == [e.score for e in second.entries]
    assert [e.match for e in first.entries] == [e.match for e in second.entries]


@pytest.mark.parametrize("intent", list(Intent))
def test_an_empty_genre_profile_leaves_the_ranking_unchanged(intent):
    rows = tier_rows()
    side_a = [track("Side Artist", "Side Song", ["Gritty"], feats())]  # a mood is not a genre
    tagged = run(side_a, intent, rows, limit=20)
    plain = run(side_a, intent, strip_tags(rows), limit=20)
    assert not tagged.genre_profile
    assert ids(tagged) == ids(plain)
    assert [e.score for e in tagged.entries] == [e.score for e in plain.entries]
    assert all(e.match is None for e in tagged.entries)


def test_without_genres_the_selection_is_by_distance_alone():
    rows = tier_rows()
    side_a = [track("Side Artist", "Side Song", features=feats())]
    result = run(side_a, Intent.SAME_VIBE, rows, limit=6)
    assert ids(result) == ["e1", "j1", "r1", "a1", "m1", "m2"]


# --- regression: the reported bug ------------------------------------------------------------


def test_regression_dark_electronic_does_not_beat_metal_and_rock():
    """Slipknot-like Side A: a dark electronic row is closer in mood than the
    metal and rock rows, and used to come first on distance alone."""
    rows = [
        drow("dark_electro", ["electronic", "gritty"], energy=0.81, valence=0.37, tempo=128.0),
        drow("metal_1", ["metal"], energy=0.7, valence=0.4, tempo=120.0),
        drow("metal_2", ["metal"], energy=0.68, valence=0.42, tempo=125.0),
        drow("rock_1", ["rock", "defiant"], energy=0.65, valence=0.45, tempo=116.0),
        drow("pop_1", ["pop"], energy=0.7, valence=0.6, tempo=118.0),
    ]
    side_a = [track("Slipknot", "Psychosocial", ["Metal"], feats(0.79, 0.29, 117.0))]
    before = run(side_a, Intent.SAME_VIBE, strip_tags(rows), limit=5)
    assert ids(before)[0] == "dark_electro"

    after = run(side_a, Intent.SAME_VIBE, rows, limit=3)
    assert ids(after) == ["metal_1", "metal_2", "rock_1"]
    assert buckets(after) == [Bucket.SAME, Bucket.SAME, Bucket.RELATED]

    full = run(side_a, Intent.SAME_VIBE, rows, limit=5)
    assert ids(full)[:3] == ["metal_1", "metal_2", "rock_1"]
    assert set(ids(full)[3:]) == {"dark_electro", "pop_1"}


def test_smoothing_only_reorders_the_tiered_selection():
    rows = tier_rows()
    raw = run(metal_side_a(), Intent.SAME_VIBE, rows, limit=4, smooth=False)
    smoothed = run(metal_side_a(), Intent.SAME_VIBE, rows, limit=4, smooth=True)
    assert sorted(ids(raw)) == sorted(ids(smoothed))
    assert {e.row.dataset_id: e.match for e in raw.entries} == {
        e.row.dataset_id: e.match for e in smoothed.entries
    }
