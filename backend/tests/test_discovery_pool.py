"""Discovery pools, the contrast genre, rank weighting, and selection."""

import random
from collections import Counter

import pytest
from discovery_helpers import (
    FakeProvider,
    ScriptedRandom,
    dtrack,
    metal_rows,
    related,
)
from test_engine import drow, features, track
from test_recommend_side_b import playable

from app.dataset import FeatureIndex
from app.dataset.heuristics import GENRE_PRIORS
from app.models.track import Source
from app.recommender import VectorIndex
from app.recommender.discovery_pool import (
    CONTRAST_TIE_WINDOW,
    RANK_WEIGHT_SPREAD,
    DiscoveryPool,
    build_pool,
    choose_contrast_genre,
    pick_count,
    rank_weights,
    select_picks,
)
from app.recommender.estimate import genre_estimate
from app.recommender.explain import explain_discovery
from app.recommender.genres import GenreProfile
from app.recommender.models import DiscoveryInfo, Intent, Origin

SAME = Intent.SAME_VIBE
DEEP = Intent.DEEP_CUT_DISCOVERY
TWIST = Intent.PLOT_TWIST

# --- scenario -----------------------------------------------------------------


def rows():
    return [
        drow(
            "s1", artist="Slipknot", title="Psychosocial", tags=["metal"],
            energy=0.9, valence=0.3, tempo=140.0,
        ),
        drow(
            "k1", artist="Korn", title="Freak on a Leash", tags=["alternative"],
            energy=0.8, valence=0.35, tempo=120.0,
        ),
        *metal_rows(),
    ]


def indexes():
    data = rows()
    return VectorIndex.from_rows(data), FeatureIndex.from_rows(data)


def slipknot_side_a():
    return [playable(Source.DEEZER, "sa1", "Slipknot", "Psychosocial")]


def metal_provider(**overrides) -> FakeProvider:
    config = dict(
        artists={"Slipknot": "117"},
        related={
            "117": [
                related("1327", "Korn"),
                related("935", "Drowning Pool"),
                related("406", "Avenged Sevenfold"),
            ]
        },
        tops={
            "117": [
                dtrack("1", "Slipknot", "Duality", rank=879754),
                # Same song as Side A under another ID: excluded by dedup_key.
                dtrack("2", "Slipknot", "Psychosocial (Remastered)", rank=834310),
                dtrack("3", "Slipknot", "Before I Forget", rank=799850),
            ],
            "1327": [
                dtrack("11", "Korn", "Blind", rank=500000),
                dtrack("12", "Korn", "Falling Away From Me", rank=400000),
            ],
            "935": [
                dtrack("21", "Drowning Pool", "Bodies", rank=300000),
                dtrack("22", "Slipknot", "Surprise Collab", rank=100000),
                dtrack("23", "Korn", "Another Korn Song", rank=90000),
            ],
            "406": [dtrack("31", "Avenged Sevenfold", "Nightmare", rank=250000)],
        },
    )
    config.update(overrides)
    return FakeProvider(**config)


async def pool_for(
    intent,
    provider,
    side_a=None,
    rng=None,
    profile=None,
    sample=3,
    max_requests=12,
    data_rows=None,
) -> DiscoveryPool:
    if data_rows is None:
        vector_index, feature_index = indexes()
    else:
        vector_index, feature_index = VectorIndex.from_rows(data_rows), FeatureIndex.from_rows(data_rows)
    return await build_pool(
        intent,
        side_a or slipknot_side_a(),
        provider,
        rng or ScriptedRandom(),
        vector_index=vector_index,
        feature_index=feature_index,
        profile=profile or {"energy": 0.9, "valence": 0.3, "tempo": 140.0},
        genre_profile=GenreProfile({"metal": 1.0}),
        artist_sample=sample,
        max_requests=max_requests,
    )


def titles(pool: DiscoveryPool) -> list[str]:
    return [p.track.title for p in pool.picks]


# --- Same Vibe ------------------------------------------------------------------


async def test_same_vibe_pool_has_own_and_related_tracks_without_side_a():
    provider = metal_provider()
    pool = await pool_for(SAME, provider, rng=ScriptedRandom(ints=(2,)))
    # Own top tracks (the remastered Side A song is excluded), then two related artists.
    assert titles(pool) == [
        "Duality", "Before I Forget",
        "Blind", "Falling Away From Me",
        "Bodies", "Surprise Collab", "Another Korn Song",
    ]
    assert [c for c in provider.calls if c[0] == "top"] == [
        ("top", "117"), ("top", "1327"), ("top", "935"),
    ]
    assert all(p.candidate.origin is Origin.DISCOVERY for p in pool.picks)
    assert pool.requests == 5


async def test_same_vibe_related_artists_count_is_one_or_two():
    one = await pool_for(SAME, metal_provider(), rng=ScriptedRandom(ints=(1,)))
    assert "Bodies" not in titles(one) and "Blind" in titles(one)


async def test_same_vibe_related_tracks_inherit_the_related_artists_genres_when_known():
    pool = await pool_for(SAME, metal_provider(), rng=ScriptedRandom(ints=(2,)))
    by_title = {p.track.title: p.candidate for p in pool.picks}
    # Korn is in the dataset (alternative); Drowning Pool is not, so it takes Slipknot's.
    assert by_title["Blind"].discovery.inferred_genres == {"alternative"}
    assert by_title["Bodies"].discovery.inferred_genres == {"metal"}
    assert by_title["Duality"].discovery.inferred_genres == {"metal"}
    assert by_title["Bodies"].row.tags == ["metal"]


async def test_same_vibe_info_names_the_side_a_artist_not_the_related_one():
    pool = await pool_for(SAME, metal_provider(), rng=ScriptedRandom(ints=(2,)))
    by_title = {p.track.title: p.candidate.discovery for p in pool.picks}
    assert by_title["Duality"].artist == "Slipknot" and not by_title["Duality"].related
    assert by_title["Blind"].artist == "Slipknot" and by_title["Blind"].related
    assert by_title["Blind"].genre == "alternative"
    assert by_title["Duality"].genre == "metal"


async def test_discovery_picks_estimate_mood_with_the_side_a_cascade():
    pool = await pool_for(SAME, metal_provider(), rng=ScriptedRandom(ints=(2,)))
    by_title = {p.track.title: p for p in pool.picks}
    # Slipknot and Korn are in the dataset: their mean features (artist tier).
    assert by_title["Duality"].candidate.discovery.tier == "artist"
    assert by_title["Duality"].candidate.row.tempo == 140.0
    assert by_title["Duality"].candidate.row.valence == pytest.approx(0.3)
    assert by_title["Blind"].candidate.row.tempo == 120.0
    # Drowning Pool is not: its inferred genre (metal) gives the genre tier.
    genre = by_title["Bodies"].candidate
    assert genre.discovery.tier == "genre"
    assert genre.row.tempo == GENRE_PRIORS["metal"].tempo
    assert all(p.candidate.tempo_estimated for p in pool.picks)


async def test_a_dataset_match_is_the_exact_tier_with_real_features():
    side_a = slipknot_side_a()
    provider = metal_provider(
        tops={"117": [dtrack("5", "Korn", "Freak on a Leash")], "1327": [], "935": [], "406": []}
    )
    pool = await pool_for(SAME, provider, side_a=side_a, rng=ScriptedRandom(ints=(1,)))
    (pick,) = [p for p in pool.picks if p.track.title == "Freak on a Leash"]
    assert pick.candidate.discovery.tier == "exact"
    assert not pick.candidate.tempo_estimated
    assert pick.candidate.row.tempo == 120.0


async def test_per_artist_cap_applies_when_selecting_not_when_pooling():
    provider = metal_provider(
        tops={"117": [dtrack(str(i), "Slipknot", f"Song {i}") for i in range(1, 6)]}
    )
    pool = await pool_for(SAME, provider)
    assert len(pool) == 5
    drawn = select_picks(pool, 5, slipknot_side_a(), SAME, ScriptedRandom())
    assert len(drawn) == 2  # Same Vibe allows 2 tracks per artist


# --- Deep Cut -------------------------------------------------------------------


async def test_deep_cut_pool_has_only_related_artists_tracks():
    provider = metal_provider()
    pool = await pool_for(DEEP, provider, rng=ScriptedRandom(ints=(2,)))
    assert ("top", "117") not in provider.calls
    assert titles(pool)  # something was found
    assert all(p.candidate.discovery.related for p in pool.picks)


async def test_deep_cut_excludes_every_side_a_artist():
    side_a = [
        *slipknot_side_a(),
        playable(Source.DEEZER, "sa2", "Korn", "Some Korn Song"),
    ]
    provider = metal_provider()
    pool = await pool_for(DEEP, provider, side_a=side_a, rng=ScriptedRandom(ints=(2,)))
    artists = {p.track.artist for p in pool.picks}
    assert artists == {"Drowning Pool", "Avenged Sevenfold"}
    # Korn was a related artist but is on Side A, so its tracks were never fetched,
    # and the Slipknot and Korn tracks credited under other artists' lists are dropped.
    assert ("top", "1327") not in provider.calls
    assert "Surprise Collab" not in titles(pool)
    assert "Another Korn Song" not in titles(pool)


async def test_deep_cut_excludes_a_featured_first_artist():
    side_a = [playable(Source.DEEZER, "sa3", "Slipknot & Friend", "Collab")]
    provider = metal_provider(
        artists={"Slipknot": "117"},
        tops={"935": [dtrack("22", "Slipknot", "Solo Slipknot"), dtrack("21", "Drowning Pool", "Bodies")]},
    )
    pool = await pool_for(DEEP, provider, side_a=side_a, rng=ScriptedRandom(ints=(2,)))
    assert "Solo Slipknot" not in titles(pool)
    assert "Bodies" in titles(pool)


async def test_deep_cut_marks_lesser_heard_below_the_pool_median_rank():
    provider = metal_provider(
        related={"117": [related("935", "Drowning Pool"), related("406", "Avenged Sevenfold")]},
        tops={
            "935": [dtrack("21", "Drowning Pool", "Low", rank=100), dtrack("22", "Drowning Pool", "Mid", rank=200)],
            "406": [dtrack("31", "Avenged Sevenfold", "High", rank=300), dtrack("32", "Avenged Sevenfold", "NoRank", rank=None)],
        },
    )
    pool = await pool_for(DEEP, provider, rng=ScriptedRandom(ints=(2,)))
    flags = {p.track.title: p.candidate.discovery.lesser_heard for p in pool.picks}
    # Known ranks 100, 200, 300: the median is 200, so only 100 is below it.
    assert flags == {"Low": True, "Mid": False, "High": False, "NoRank": False}


async def test_deep_cut_a_pool_of_one_is_not_lesser_heard():
    provider = metal_provider(
        related={"117": [related("935", "Drowning Pool")]},
        tops={"935": [dtrack("21", "Drowning Pool", "Only", rank=100)]},
    )
    pool = await pool_for(DEEP, provider)
    assert [p.candidate.discovery.lesser_heard for p in pool.picks] == [False]


# --- rank weighting ----------------------------------------------------------------


def test_rank_weights_formula():
    weights = rank_weights([10, 20, 30, 40, None])
    assert weights == pytest.approx(
        [1.0, 1 - RANK_WEIGHT_SPREAD / 3, 1 - 2 * RANK_WEIGHT_SPREAD / 3, 1 - RANK_WEIGHT_SPREAD, 1 - RANK_WEIGHT_SPREAD / 2]
    )
    assert RANK_WEIGHT_SPREAD == 0.75


def test_rank_weights_ties_share_the_mean_position():
    # Positions 0 and 1 tie: percentile 0.5 / 2 = 0.25. The last one is 1.
    assert rank_weights([5, 5, 9]) == pytest.approx([1 - 0.75 * 0.25, 1 - 0.75 * 0.25, 0.25])


def test_rank_weights_lone_and_empty():
    assert rank_weights([123]) == [1.0]
    assert rank_weights([None]) == [1 - RANK_WEIGHT_SPREAD / 2]
    assert rank_weights([]) == []


def test_rank_weights_ignore_the_scale_of_rank():
    assert rank_weights([1, 2, 3]) == pytest.approx(rank_weights([1_000, 2_000_000, 3_000_000_000]))


def test_rank_weights_are_always_positive_and_favour_low_rank():
    weights = rank_weights([900_000, 5, 40_000, 700])
    assert min(weights) >= 1 - RANK_WEIGHT_SPREAD > 0
    assert weights[1] == max(weights) and weights[0] == min(weights)


async def test_deep_cut_selection_draws_with_the_rank_weights():
    provider = metal_provider(
        related={"117": [related("935", "Drowning Pool")]},
        tops={"935": [dtrack(str(i), "Drowning Pool", f"T{i}", rank=r) for i, r in enumerate((300, 100, 200), 1)]},
    )
    pool = await pool_for(DEEP, provider)
    rng = ScriptedRandom()
    select_picks(pool, 1, slipknot_side_a(), DEEP, rng)
    assert rng.calls == ["choices"]
    assert rng.weights[0] == pytest.approx(rank_weights([300, 100, 200]))


async def test_same_vibe_selection_is_uniform():
    pool = await pool_for(SAME, metal_provider())
    rng = ScriptedRandom()
    select_picks(pool, 1, slipknot_side_a(), SAME, rng)
    assert rng.calls == ["randrange"]


async def test_deep_cut_draws_favour_low_ranks_statistically():
    provider = metal_provider(
        related={"117": [related("935", "Drowning Pool"), related("406", "Avenged Sevenfold")]},
        tops={
            "935": [dtrack("21", "Drowning Pool", "Deep", rank=10)],
            "406": [dtrack("31", "Avenged Sevenfold", "Hit", rank=900_000)],
        },
    )
    pool = await pool_for(DEEP, provider, rng=ScriptedRandom(ints=(2,)))
    rng = random.Random(7)
    firsts = Counter(select_picks(pool, 1, slipknot_side_a(), DEEP, rng)[0].track.title for _ in range(2000))
    assert firsts["Deep"] > 1.5 * firsts["Hit"] > 0  # weights are 1 against 0.25


# --- Plot Twist ---------------------------------------------------------------------


def test_contrast_genre_for_a_dark_profile_has_a_valence_far_above_it():
    rng = ScriptedRandom()
    assert choose_contrast_genre(0.34, rng) == "latin"
    # Reggae has the same prior valence but its estimate (0.63) is too close.
    assert genre_estimate(["reggae"]).valence - 0.34 < 0.3
    assert rng.calls == []


def test_contrast_genre_for_a_bright_profile():
    assert choose_contrast_genre(0.85, ScriptedRandom()) == "metal"


def test_contrast_genre_none_without_a_contrasting_charted_genre():
    # 0.4 is within 0.3 of every charted genre's estimate.
    assert choose_contrast_genre(0.4, ScriptedRandom()) is None


def test_contrast_genre_ties_are_broken_by_the_rng():
    rng = ScriptedRandom()
    # At 0.0, reggae and latin both have a prior valence of 0.75.
    assert choose_contrast_genre(0.0, rng) == "latin"
    assert rng.calls == ["choice"]
    seen = {choose_contrast_genre(0.0, random.Random(seed)) for seed in range(20)}
    assert seen == {"latin", "reggae"}
    assert CONTRAST_TIE_WINDOW == 0.05


def test_contrast_genre_is_deterministic_for_a_seed():
    for seed in range(5):
        assert choose_contrast_genre(0.0, random.Random(seed)) == choose_contrast_genre(0.0, random.Random(seed))


def chart_provider(genre="latin", tracks=None) -> FakeProvider:
    return FakeProvider(
        charts={
            genre: tracks
            or [dtrack("c1", "Chart Artist", "Hit One"), dtrack("c2", "Other Artist", "Hit Two")]
        }
    )


async def test_plot_twist_pool_is_the_contrast_genre_chart():
    provider = chart_provider()
    pool = await pool_for(TWIST, provider, profile={"energy": 0.9, "valence": 0.34, "tempo": 140.0})
    assert pool.contrast_genre == "latin"
    assert provider.calls == [("chart", "latin")]
    assert pool.requests == 1
    assert titles(pool) == ["Hit One", "Hit Two"]
    info = pool.picks[0].candidate.discovery
    assert (info.genre, info.tier, info.artist, info.related) == ("latin", "genre", None, False)
    estimate = genre_estimate(["latin"])
    assert pool.picks[0].candidate.row.valence == pytest.approx(estimate.valence)
    assert pool.picks[0].candidate.row.tempo == estimate.tempo


async def test_plot_twist_filters_by_the_estimated_valence():
    # A chart artist the dataset knows (valence 0.35) estimates too close to 0.34.
    close = dtrack("c3", "Korn", "Too Close")
    provider = chart_provider(tracks=[close, dtrack("c1", "Chart Artist", "Hit One")])
    pool = await pool_for(TWIST, provider, profile={"energy": 0.9, "valence": 0.34, "tempo": 140.0})
    assert titles(pool) == ["Hit One"]


async def test_plot_twist_without_a_contrast_genre_makes_no_request():
    provider = chart_provider()
    pool = await pool_for(TWIST, provider, profile={"energy": 0.5, "valence": 0.4, "tempo": 120.0})
    assert len(pool) == 0 and provider.calls == [] and pool.requests == 0


# --- empty pools and failures -------------------------------------------------------------


@pytest.mark.parametrize("intent", [SAME, DEEP, TWIST])
async def test_a_failing_provider_gives_an_empty_pool(intent):
    provider = metal_provider(error=RuntimeError("boom"))
    provider.charts = {"latin": [dtrack("c1", "Chart Artist", "Hit One")]}
    pool = await pool_for(intent, provider, profile={"energy": 0.9, "valence": 0.34, "tempo": 140.0})
    assert len(pool) == 0


@pytest.mark.parametrize("intent", [SAME, DEEP])
async def test_no_usable_side_a_artist_gives_an_empty_pool(intent):
    provider = metal_provider()
    side_a = [track(" ", "Untitled", features())]
    pool = await pool_for(intent, provider, side_a=side_a)
    assert len(pool) == 0 and provider.calls == []


@pytest.mark.parametrize("intent", [SAME, DEEP])
async def test_unknown_artists_give_an_empty_pool(intent):
    side_a = [playable(Source.DEEZER, "x", "Nobody Known", "Song")]
    pool = await pool_for(intent, metal_provider(), side_a=side_a)
    assert len(pool) == 0


async def test_no_vector_index_gives_an_empty_pool():
    provider = metal_provider()
    pool = await build_pool(
        SAME, slipknot_side_a(), provider, ScriptedRandom(),
        vector_index=None, feature_index=None, profile={"valence": 0.3},
        genre_profile=GenreProfile.empty(), artist_sample=3,
    )
    assert len(pool) == 0 and provider.calls == []


# --- request cap ----------------------------------------------------------------------------------


def many_artists_side_a(count: int):
    return [playable(Source.DEEZER, f"a{i}", f"Artist {i}", f"Song {i}") for i in range(count)]


def many_artists_provider(count: int) -> FakeProvider:
    return FakeProvider(
        artists={f"Artist {i}": str(100 + i) for i in range(count)},
        related={
            str(100 + i): [related(str(200 + i * 10 + j), f"Rel {i}-{j}") for j in range(4)]
            for i in range(count)
        },
        tops={
            **{str(100 + i): [dtrack(f"o{i}", f"Artist {i}", f"Own {i}")] for i in range(count)},
            **{
                str(200 + i * 10 + j): [dtrack(f"r{i}{j}", f"Rel {i}-{j}", f"Rel Song {i}-{j}")]
                for i in range(count)
                for j in range(4)
            },
        },
    )


@pytest.mark.parametrize("intent", [SAME, DEEP])
@pytest.mark.parametrize("sample", [1, 3, 5])
@pytest.mark.parametrize("seed", range(6))
async def test_the_request_cap_is_never_exceeded(intent, sample, seed):
    provider = many_artists_provider(8)
    pool = await pool_for(
        intent, provider, side_a=many_artists_side_a(8), rng=random.Random(seed), sample=sample
    )
    assert len(provider.calls) <= 12
    assert pool.requests == len(provider.calls) <= 12


async def test_plot_twist_costs_one_request():
    provider = chart_provider()
    await pool_for(TWIST, provider, profile={"energy": 0.9, "valence": 0.34, "tempo": 140.0})
    assert len(provider.calls) == 1


async def test_same_vibe_with_five_artists_leaves_no_budget_for_related_tops():
    provider = many_artists_provider(8)
    pool = await pool_for(SAME, provider, side_a=many_artists_side_a(8), sample=5)
    # 12 // 3 = 4 artists: find + related + top each, so exactly the whole budget.
    assert len(provider.calls) == 12
    assert {c[0] for c in provider.calls} == {"find", "related", "top"}
    assert all(t.startswith("Own") for t in titles(pool))


async def test_fairness_every_artist_gets_a_related_artist_before_any_gets_a_second():
    provider = many_artists_provider(3)
    # Always ask for two related artists each. 9 requests are spent, 3 are left.
    pool = await pool_for(
        SAME, provider, side_a=many_artists_side_a(3), rng=ScriptedRandom(ints=(2, 2, 2)), sample=3
    )
    related_tops = [c for c in provider.calls if c[0] == "top" and int(c[1]) >= 200]
    assert len(related_tops) == 3
    assert len({provider_artist for provider_artist in (int(c[1]) // 10 for c in related_tops)}) == 3
    assert pool.requests == 12


# --- D and max_share -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "target,share,upper",
    [(27, 0.3, 8), (10, 0.3, 3), (5, 0.3, 1), (1, 0.3, 1), (0, 0.3, 1), (30, 0.5, 15), (20, 0.05, 1)],
)
def test_pick_count_stays_within_one_and_the_share(target, share, upper):
    seen = {pick_count(target, share, 50, random.Random(seed)) for seed in range(200)}
    assert min(seen) == 1 and max(seen) == upper


def test_pick_count_follows_randint_bounds():
    rng = ScriptedRandom(ints=(3,))
    assert pick_count(27, 0.3, 50, rng) == 3
    assert pick_count(27, 0.3, 50, ScriptedRandom()) == 8


def test_pick_count_floors_without_float_error():
    # 10 * 0.3 is 3.0000000000000004 and 0.1 * 30 is 3.0000000000000004 too.
    assert pick_count(10, 0.3, 5, ScriptedRandom()) == 3
    assert pick_count(30, 0.1, 5, ScriptedRandom()) == 3


def test_pick_count_is_zero_for_an_empty_pool_or_a_zero_share():
    rng = ScriptedRandom()
    assert pick_count(27, 0.3, 0, rng) == 0
    assert pick_count(27, 0.0, 10, rng) == 0
    assert rng.calls == []


# --- selection -------------------------------------------------------------------------------------


async def test_select_picks_dedupes_against_side_a_and_each_other():
    twin = dtrack("90", "Drowning Pool", "Bodies (Remastered 2020)")
    provider = metal_provider(
        related={"117": [related("935", "Drowning Pool")]},
        tops={
            "935": [dtrack("21", "Drowning Pool", "Bodies"), twin, dtrack("21", "Drowning Pool", "Bodies Again")],
            "117": [],
        },
    )
    pool = await pool_for(SAME, provider)
    chosen = select_picks(pool, 10, slipknot_side_a(), SAME, ScriptedRandom())
    assert [p.track.track_id for p in chosen] == ["dz_21"]


async def test_select_picks_never_returns_more_than_asked_or_available():
    pool = await pool_for(SAME, metal_provider(), rng=ScriptedRandom(ints=(2,)))
    assert select_picks(pool, 0, slipknot_side_a(), SAME, ScriptedRandom()) == []
    assert len(select_picks(pool, 3, slipknot_side_a(), SAME, ScriptedRandom())) == 3
    assert len(select_picks(pool, 99, slipknot_side_a(), SAME, ScriptedRandom())) <= len(pool)


async def big_pool():
    count = 12
    provider = FakeProvider(
        artists={"Slipknot": "117"},
        related={"117": []},
        tops={"117": []},
    )
    provider.related["117"] = [related(str(500 + i), f"Band {i}") for i in range(count)]
    for i in range(count):
        provider.tops[str(500 + i)] = [dtrack(f"b{i}", f"Band {i}", f"Track {i}", rank=1000 * (i + 1))]
    return await pool_for(DEEP, provider, rng=random.Random(0))


async def test_selection_is_reproducible_for_a_seed_and_varies_with_it():
    pool = await big_pool()
    assert len(pool) >= 2
    outcomes = {}
    for seed in range(8):
        first = [p.track.track_id for p in select_picks(pool, 3, slipknot_side_a(), DEEP, random.Random(seed))]
        again = [p.track.track_id for p in select_picks(pool, 3, slipknot_side_a(), DEEP, random.Random(seed))]
        assert first == again
        outcomes[seed] = tuple(first)
    assert len(set(outcomes.values())) > 1


async def test_pool_building_is_reproducible_for_a_seed_and_varies_with_it():
    seen = set()
    for seed in range(10):
        results = []
        for _ in range(2):
            provider = many_artists_provider(8)
            pool = await pool_for(
                DEEP, provider, side_a=many_artists_side_a(8), rng=random.Random(seed), sample=3
            )
            results.append((tuple(provider.calls), tuple(titles(pool))))
        assert results[0] == results[1]
        seen.add(results[0])
    assert len(seen) > 1


# --- notes ------------------------------------------------------------------------------------------


def stand_in(tempo=120.0):
    return drow("discovery:dz_1", tempo=tempo)


def note(info, previous=None, estimated=False, tempo=120.0):
    return explain_discovery(info, stand_in(tempo), previous, estimated)


def test_same_vibe_notes():
    assert note(DiscoveryInfo(SAME, artist="Slipknot", genre="metal")) == (
        "Fresh pick: more from Slipknot, found outside our mood catalog."
    )
    assert note(DiscoveryInfo(SAME, artist="Slipknot", related=True, genre="metal")) == (
        "Fresh pick: from an artist related to Slipknot (metal), found outside our mood catalog."
    )
    assert note(DiscoveryInfo(SAME, artist="Slipknot", related=True)) == (
        "Fresh pick: from an artist related to Slipknot, found outside our mood catalog."
    )


def test_deep_cut_notes_say_lesser_heard_only_when_flagged():
    flagged = DiscoveryInfo(DEEP, artist="Slipknot", related=True, lesser_heard=True)
    plain = DiscoveryInfo(DEEP, artist="Slipknot", related=True)
    assert note(flagged) == (
        "Fresh pick: a lesser-heard track from an artist related to Slipknot, "
        "found outside our mood catalog."
    )
    assert note(plain) == (
        "Fresh pick: a track from an artist related to Slipknot, found outside our mood catalog."
    )


def test_plot_twist_notes_by_tier():
    genre = DiscoveryInfo(TWIST, genre="pop", tier="genre")
    assert note(genre) == (
        "Fresh pick: a pop chart track to flip the mood (mood estimated from genre), "
        "found outside our mood catalog."
    )
    assert "(mood estimated)," in note(DiscoveryInfo(TWIST, genre="pop", tier="artist"))
    assert "mood" not in note(DiscoveryInfo(TWIST, genre="pop", tier="exact")).split("flip the mood")[1].split(",")[0]
    assert note(DiscoveryInfo(TWIST)).startswith("Fresh pick: a chart track to flip the mood")


def test_every_note_starts_with_the_prefix_and_has_no_source_or_url():
    infos = [
        DiscoveryInfo(SAME, artist="Slipknot"),
        DiscoveryInfo(SAME, artist="Slipknot", related=True, genre="metal"),
        DiscoveryInfo(DEEP, artist="Slipknot", related=True, lesser_heard=True),
        DiscoveryInfo(TWIST, genre="pop"),
    ]
    for info in infos:
        text = note(info, previous=120.0, estimated=True)
        assert text.startswith("Fresh pick: ")
        assert "http" not in text.lower()
        assert not any(s.value.lower() in text.lower() for s in Source)


def test_transition_suffix_with_and_without_estimated_tempos():
    info = DiscoveryInfo(SAME, artist="Slipknot")
    assert note(info, previous=124.0, estimated=False).endswith(
        "outside our mood catalog. Smooth transition from 124 to 120 BPM."
    )
    assert note(info, previous=124.0, estimated=True).endswith(
        "outside our mood catalog. Smooth transition from 124 to 120 BPM (estimated)."
    )
    # A gap over 8 BPM, or no previous track, adds nothing.
    assert "transition" not in note(info, previous=150.0, estimated=True)
    assert "transition" not in note(info, previous=None, estimated=True)
