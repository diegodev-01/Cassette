"""Scoring and weighted random selection of live picks."""

import math
import random
from collections import Counter

import pytest
from test_engine import drow

from app.models.track import Playback, PlaybackType, Source, Track, make_track_id
from app.recommender.engine import OBSCURITY_WEIGHT
from app.recommender.genres import GenreProfile
from app.recommender.live_pool import LivePick
from app.recommender.live_select import (
    LIVE_TEMPERATURE,
    eligible_picks,
    sampling_weights,
    score_picks,
    select_live,
    weighted_order,
)
from app.recommender.models import Intent, LiveInfo, Origin, SideBCandidate
from app.recommender.vectors import make_vector

SAME = Intent.SAME_VIBE
DEEP = Intent.DEEP_CUT_DISCOVERY
TWIST = Intent.PLOT_TWIST

QUERY = make_vector(0.8, 0.4, 130.0, 0.5)
NO_GENRES = GenreProfile.empty()


def lp(
    native: str,
    artist: str | None = None,
    genre: str = "metal",
    energy: float = 0.8,
    valence: float = 0.4,
    tempo: float = 130.0,
    rank: int | None = None,
    source: Source = Source.DEEZER,
    title: str | None = None,
    duration: int = 200,
    url: str | None = "https://cdn.example.com/a.mp3",
    ptype: PlaybackType = PlaybackType.PREVIEW,
) -> LivePick:
    track = Track(
        track_id=make_track_id(source, native),
        source=source,
        title=title or f"Title {native}",
        artist=artist or f"Artist {native}",
        duration_sec=duration,
        playback=Playback(type=ptype, url=url),
    )
    row = drow(
        f"live:{track.track_id}",
        artist=track.artist,
        title=track.title,
        energy=energy,
        valence=valence,
        tempo=tempo,
        danceability=0.5,
        tags=[genre],
    )
    info = LiveInfo(
        intent=SAME, inferred_genres=frozenset({genre}), genre=genre, tier="genre"
    )
    candidate = SideBCandidate(row=row, score=0.0, origin=Origin.LIVE, live=info)
    return LivePick(track, candidate, rank)


def run(picks, intent=SAME, seed=1, limit=10, genres=NO_GENRES, **kwargs):
    return select_live(
        picks,
        intent,
        query_vector=QUERY,
        default_danceability=0.5,
        genre_profile=genres,
        limit=limit,
        rng=random.Random(seed),
        **kwargs,
    )


def ids(picks) -> list[str]:
    return [p.track.track_id for p in picks]


@pytest.fixture
def spread() -> list[LivePick]:
    """Twelve picks by twelve artists with distances from 0 to about 0.5."""
    return [lp(str(i), energy=0.8 - 0.04 * i, valence=0.4 + 0.01 * i) for i in range(12)]


# --- constants -------------------------------------------------------------------


def test_the_temperature_is_the_documented_default():
    assert LIVE_TEMPERATURE == 0.15


# --- scoring ---------------------------------------------------------------------


def test_same_vibe_score_is_the_distance_to_the_profile():
    near = lp("1", energy=0.8, valence=0.4, tempo=130.0)
    far = lp("2", energy=0.2, valence=0.9, tempo=130.0)
    near_score, far_score = score_picks([near, far], SAME, QUERY, 0.5)
    assert near_score == pytest.approx(0.0, abs=1e-6)
    assert far_score == pytest.approx(math.hypot(0.6, 0.5), abs=1e-5)


def test_plot_twist_score_is_the_distance_to_the_given_flipped_vector():
    flipped = make_vector(0.8, 0.6, 130.0, 0.5)
    happy = lp("1", valence=0.6)
    sad = lp("2", valence=0.4)
    happy_score, sad_score = score_picks([happy, sad], TWIST, flipped, 0.5)
    assert happy_score == pytest.approx(0.0, abs=1e-6)
    assert sad_score == pytest.approx(0.2, abs=1e-5)


def test_deep_cut_adds_a_popularity_penalty_normalized_within_the_pool():
    picks = [lp("1", rank=100), lp("2", rank=200), lp("3", rank=300)]
    same_vibe = score_picks(picks, SAME, QUERY, 0.5)
    deep = score_picks(picks, DEEP, QUERY, 0.5)
    penalties = [d - s for d, s in zip(deep, same_vibe)]
    # Percentiles 0, 0.5 and 1.
    assert penalties == pytest.approx([0.0, 0.5 * OBSCURITY_WEIGHT, OBSCURITY_WEIGHT], abs=1e-6)


def test_the_popularity_penalty_is_per_source():
    deezer = [lp("1", rank=1_000_000), lp("2", rank=10)]
    audius = [lp("3", rank=50, source=Source.AUDIUS), lp("4", rank=5, source=Source.AUDIUS)]
    penalties = [
        d - s
        for d, s in zip(
            score_picks(deezer + audius, DEEP, QUERY, 0.5),
            score_picks(deezer + audius, SAME, QUERY, 0.5),
        )
    ]
    # The most popular of each source has the full penalty, the least popular none.
    assert penalties == pytest.approx([OBSCURITY_WEIGHT, 0.0, OBSCURITY_WEIGHT, 0.0], abs=1e-6)


def test_a_pick_without_popularity_gets_the_middle_penalty():
    [score] = score_picks([lp("1", rank=None)], DEEP, QUERY, 0.5)
    assert score == pytest.approx(0.5 * OBSCURITY_WEIGHT, abs=1e-6)


def test_deep_cut_prefers_the_less_popular_track_at_equal_distance():
    picks = [lp("1", rank=900_000), lp("2", rank=10)]
    wins = Counter(ids(run(picks, DEEP, seed=s, limit=1))[0] for s in range(400))
    assert wins["dz_2"] > wins["dz_1"]


# --- weights ---------------------------------------------------------------------


def test_weights_are_exp_of_minus_the_gap_to_the_best_over_the_temperature():
    weights = sampling_weights([0.2, 0.2 + LIVE_TEMPERATURE, 0.2 + 2 * LIVE_TEMPERATURE])
    assert weights == pytest.approx([1.0, math.exp(-1), math.exp(-2)])


def test_weights_only_depend_on_score_differences():
    assert sampling_weights([1.0, 1.3]) == pytest.approx(sampling_weights([0.0, 0.3]))


def test_weights_have_a_floor_and_an_empty_input_gives_nothing():
    assert sampling_weights([0.0, 1000.0])[1] > 0
    assert sampling_weights([]) == []


def test_a_higher_temperature_flattens_the_weights():
    cold = sampling_weights([0.0, 0.3], 0.1)[1]
    hot = sampling_weights([0.0, 0.3], 1.0)[1]
    assert cold < hot < 1.0


# --- weighted order -----------------------------------------------------------------


def test_weighted_order_is_a_permutation():
    order = weighted_order([1.0] * 8, [f"k{i}" for i in range(8)], random.Random(3))
    assert sorted(order) == list(range(8))


def test_weighted_order_is_reproducible_and_seed_dependent():
    keys = [f"k{i}" for i in range(12)]
    weights = [1.0] * 12
    same = [weighted_order(weights, keys, random.Random(7)) for _ in range(2)]
    assert same[0] == same[1]
    orders = {tuple(weighted_order(weights, keys, random.Random(s))) for s in range(10)}
    assert len(orders) > 5


def test_weighted_order_does_not_depend_on_the_arrival_order():
    keys = [f"k{i}" for i in range(6)]
    weights = [1.0, 2.0, 3.0, 4.0, 5.0, 6.0]
    forward = weighted_order(weights, keys, random.Random(9))
    reverse = weighted_order(weights[::-1], keys[::-1], random.Random(9))
    assert [keys[i] for i in forward] == [keys[::-1][i] for i in reverse]


def test_weighted_order_draws_proportionally_to_the_weights():
    first = Counter(
        weighted_order([3.0, 1.0], ["a", "b"], random.Random(s))[0] for s in range(2000)
    )
    # P(first = a) = 3 / 4.
    assert first[0] / 2000 == pytest.approx(0.75, abs=0.05)


def test_the_best_score_is_drawn_first_most_often_with_the_documented_temperature():
    picks = [lp("1", energy=0.8), lp("2", energy=0.8 - LIVE_TEMPERATURE)]
    first = Counter(ids(run(picks, seed=s, limit=1))[0] for s in range(1500))
    expected = 1 / (1 + math.exp(-1))  # a pick one temperature farther is e times less likely
    assert first["dz_1"] / 1500 == pytest.approx(expected, abs=0.05)


# --- selection ------------------------------------------------------------------------


def test_the_same_seed_gives_the_same_selection(spread):
    assert ids(run(spread, seed=4, limit=6)) == ids(run(spread, seed=4, limit=6))


def test_different_seeds_give_different_selections(spread):
    selections = {tuple(ids(run(spread, seed=s, limit=6))) for s in range(12)}
    assert len(selections) > 3


def test_the_selection_does_not_depend_on_the_pool_order(spread):
    assert ids(run(spread, seed=2, limit=6)) == ids(run(spread[::-1], seed=2, limit=6))


def test_selection_respects_the_limit_and_scores_every_pick(spread):
    chosen = run(spread, limit=5)
    assert len(chosen) == 5
    assert all(p.candidate.score >= 0 for p in chosen)
    assert chosen[0].candidate.score != 0 or len({p.candidate.score for p in chosen}) > 1
    assert run(spread, limit=0) == [] and run([], limit=5) == []


def test_selection_does_not_use_the_global_random_module(monkeypatch, spread):
    def boom(*args, **kwargs):
        raise AssertionError("the global random module was used")

    for name in ("random", "choice", "choices", "sample", "randint", "shuffle"):
        monkeypatch.setattr(random, name, boom)
    assert len(run(spread, limit=4)) == 4


def test_blocked_ids_and_keys_are_dropped(spread):
    blocked_key = (
        __import__("app.aggregator.dedup", fromlist=["dedup_key"]).dedup_key(
            spread[1].track.artist, spread[1].track.title
        )
    )
    chosen = run(spread, limit=12, blocked_ids={"dz_0"}, blocked_keys={blocked_key})
    assert "dz_0" not in ids(chosen) and "dz_1" not in ids(chosen)
    assert len(chosen) == 10


def test_unplayable_and_repeated_picks_are_dropped():
    good = lp("1")
    no_url = lp("2", url=None)
    embed = lp("3", ptype=PlaybackType.EMBED)
    same_id = lp("1", artist="Other Artist", title="Another Title")
    same_song = lp("5", artist=good.track.artist, title=good.track.title)
    assert ids(eligible_picks([good, no_url, embed, same_id, same_song])) == ["dz_1"]


def test_per_artist_cap_is_two_for_same_vibe_and_plot_twist_and_one_for_deep_cut():
    picks = [lp(str(i), artist="Same Artist") for i in range(5)] + [lp("9", artist="Other")]
    assert Counter(p.track.artist for p in run(picks, SAME)) == {"Same Artist": 2, "Other": 1}
    assert Counter(p.track.artist for p in run(picks, TWIST)) == {"Same Artist": 2, "Other": 1}
    assert Counter(p.track.artist for p in run(picks, DEEP)) == {"Same Artist": 1, "Other": 1}


def test_the_artist_cap_is_the_same_with_genre_quotas():
    genres = GenreProfile({"metal": 1.0})
    picks = [lp(str(i), artist="Same Artist") for i in range(5)] + [lp("9", artist="Other")]
    assert Counter(p.track.artist for p in run(picks, DEEP, genres=genres)) == {
        "Same Artist": 1,
        "Other": 1,
    }


def test_the_artist_cap_applies_to_different_spellings_of_one_artist():
    picks = [lp("1", artist="Dua Lipa"), lp("2", artist="DUA LIPA"), lp("3", artist="dua  lipa")]
    assert len(run(picks, DEEP)) == 1


# --- genre quotas over live candidates -------------------------------------------------


def genre_pool():
    metal = [lp(f"m{i}", genre="metal", energy=0.8 - 0.01 * i) for i in range(10)]
    pop = [lp(f"p{i}", genre="pop", energy=0.7 - 0.01 * i, valence=0.7) for i in range(10)]
    return metal + pop


def genre_counts(picks) -> Counter:
    return Counter(next(iter(p.candidate.live.inferred_genres)) for p in picks)


@pytest.mark.parametrize("intent", [SAME, DEEP])
def test_quotas_split_the_limit_by_the_side_a_genre_weights(intent):
    genres = GenreProfile({"metal": 0.75, "pop": 0.25})
    for seed in range(5):
        chosen = run(genre_pool(), intent, seed=seed, limit=8, genres=genres)
        assert genre_counts(chosen) == {"metal": 6, "pop": 2}


def test_any_prefix_of_the_selection_follows_the_quota_proportions():
    genres = GenreProfile({"metal": 0.5, "pop": 0.5})
    chosen = run(genre_pool(), SAME, seed=3, limit=8, genres=genres)
    for size in (2, 4, 6, 8):
        assert genre_counts(chosen[:size]) == {"metal": size // 2, "pop": size // 2}


def test_unused_quota_goes_to_the_other_side_a_genres():
    genres = GenreProfile({"metal": 0.5, "pop": 0.5})
    pool = [lp(f"m{i}", genre="metal") for i in range(2)] + [
        lp(f"p{i}", genre="pop", valence=0.7) for i in range(10)
    ]
    assert genre_counts(run(pool, SAME, limit=8, genres=genres)) == {"metal": 2, "pop": 6}


def test_related_then_other_genres_fill_what_the_side_a_genres_cannot():
    genres = GenreProfile({"metal": 1.0})
    pool = [lp("m1", genre="metal")] + [lp(f"r{i}", genre="rock") for i in range(3)] + [
        lp(f"j{i}", genre="jazz") for i in range(3)
    ]
    chosen = run(pool, SAME, limit=6, genres=genres)
    counts = genre_counts(chosen)
    assert counts["metal"] == 1 and counts["rock"] == 3 and counts["jazz"] == 2
    # Related (rock) comes before other (jazz) in the order.
    kinds = [next(iter(p.candidate.live.inferred_genres)) for p in chosen]
    assert kinds.index("rock") < kinds.index("jazz")


def test_plot_twist_ignores_genre_quotas():
    genres = GenreProfile({"metal": 0.9, "pop": 0.1})
    pool = [lp(f"p{i}", genre="pop") for i in range(6)]
    assert len(run(pool, TWIST, limit=6, genres=genres)) == 6


def test_quota_selection_is_reproducible_and_seed_dependent():
    genres = GenreProfile({"metal": 0.5, "pop": 0.5})
    same = [ids(run(genre_pool(), SAME, seed=8, limit=8, genres=genres)) for _ in range(2)]
    assert same[0] == same[1]
    others = {tuple(ids(run(genre_pool(), SAME, seed=s, limit=8, genres=genres))) for s in range(10)}
    assert len(others) > 3


# --- the weight factor -----------------------------------------------------------------


def test_a_factor_changes_how_often_a_pick_is_drawn():
    picks = [lp("1"), lp("2")]
    favour_two = lambda pick: 20.0 if pick.track.track_id == "dz_2" else 1.0  # noqa: E731
    wins = Counter(ids(run(picks, seed=s, limit=1, factor=favour_two))[0] for s in range(400))
    assert wins["dz_2"] > 4 * wins["dz_1"]
