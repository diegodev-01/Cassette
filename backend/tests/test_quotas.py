"""Proportional genre quotas for Same Vibe and Deep Cut."""

import random
from collections import Counter

import pytest
from quota_fixtures import (
    feats,
    ids,
    row,
    run,
    single_genre_rows,
    single_genre_side_a,
    track,
)

from app.dataset import DatasetRow
from app.recommender.engine import Intent, SideBResult
from app.recommender.genres import Bucket, GenreMatch
from app.recommender.models import SideBCandidate
from app.recommender.genres import GenreProfile
from app.recommender.quotas import MIN_GENRE_SHARE, apportion, fill_by_quota, genre_quotas
from app.recommender.resolve import _format_quota

TIERED = [Intent.SAME_VIBE, Intent.DEEP_CUT_DISCOVERY]

# Genre moods, so mood distance alone would put pop first for a metal + pop Side A.
MOODS = {
    "metal": (0.9, 0.25, 140.0),
    "pop": (0.78, 0.6, 128.0),
    "rock": (0.8, 0.45, 128.0),
    "electronic": (0.75, 0.6, 125.0),
    "jazz": (0.3, 0.5, 100.0),
}


# Side A tracks sit at the genre extremes, so their mean mood lies next to pop.
SIDE_A_MOODS = {**MOODS, "pop": (0.7, 0.8, 118.0)}


def genre_rows(
    genre: str, count: int, prefix: str | None = None, shift: float = 0.0, **extra
) -> list[DatasetRow]:
    """`count` rows of one genre, each by its own artist, moving slowly away."""
    energy, valence, tempo = MOODS[genre]
    prefix = prefix or genre[:2]
    return [
        row(
            f"{prefix}{i:02d}",
            [genre],
            energy=energy - shift - 0.003 * i,
            valence=valence + 0.003 * i,
            tempo=tempo,
            **extra,
        )
        for i in range(count)
    ]


def side_a_of(genre_counts: dict[str, int]) -> list:
    """Exact-tier Side A tracks, each at its genre's mood and tagged with it."""
    tracks = []
    for genre, count in genre_counts.items():
        for i in range(count):
            tracks.append(
                track(f"SA {genre} {i}", f"Side {genre} {i}", [genre], feats(*SIDE_A_MOODS[genre]))
            )
    return tracks


def assigned(result: SideBResult) -> Counter[str]:
    """Picks per assigned Side A genre (`same` bucket only)."""
    return Counter(
        e.match.genre
        for e in result.entries
        if e.match is not None and e.match.bucket is Bucket.SAME
    )


def buckets(result: SideBResult) -> list[Bucket | None]:
    return [e.match.bucket for e in result.entries]


# --- quota math ------------------------------------------------------------------------------


def test_min_share_is_a_named_constant():
    assert MIN_GENRE_SHARE == 0.15


def test_largest_remainder_distributes_the_leftover_by_remainder():
    # raw 4.2, 2.1, 0.7: floors 4, 2, 0 leave one slot, for the largest remainder.
    assert apportion({"a": 0.6, "b": 0.3, "c": 0.1}, 7) == {"a": 4, "b": 2, "c": 1}


def test_an_exact_split_has_no_leftover():
    assert apportion({"a": 0.6, "b": 0.3, "c": 0.1}, 10) == {"a": 6, "b": 3, "c": 1}


def test_equal_remainders_break_by_weight():
    # raw 2.5 and 1.5: both remainders are .5, so the heavier genre takes the slot.
    assert apportion({"light": 0.375, "heavy": 0.625}, 4) == {"light": 1, "heavy": 3}


def test_equal_remainders_and_weights_break_alphabetically():
    assert apportion({"pop": 0.5, "metal": 0.5}, 5) == {"metal": 3, "pop": 2}


def test_quotas_always_add_up_to_the_limit():
    weights = {"metal": 0.37, "pop": 0.33, "rock": 0.2, "jazz": 0.1}
    for limit in range(0, 61):
        assert sum(genre_quotas(weights, limit).values()) == limit
        assert sum(apportion(weights, limit).values()) == limit


def test_no_slots_or_no_weight_gives_zero_quotas():
    assert apportion({"a": 1.0}, 0) == {"a": 0}
    assert apportion({"a": 0.0}, 5) == {"a": 0}
    assert apportion({}, 5) == {}


def test_a_genre_at_the_minimum_share_gets_a_slot():
    # Plain largest remainder: raw 0.45, 1.5, 1.05 -> 0, 2, 1.
    weights = {"a": 0.15, "b": 0.5, "c": 0.35}
    assert apportion(weights, 3) == {"a": 0, "b": 2, "c": 1}
    assert genre_quotas(weights, 3) == {"a": 1, "b": 1, "c": 1}


def test_the_donor_of_a_minimum_slot_is_the_genre_holding_the_most():
    weights = {"a": 0.15, "b": 0.6, "c": 0.25}
    # raw 0.3, 1.2, 0.5 -> floors 0,1,0, leftover 1 to c: plain {0,1,1}.
    assert apportion(weights, 2) == {"a": 0, "b": 1, "c": 1}
    # 2 slots < 3 protected genres: the rule does not apply.
    assert genre_quotas(weights, 2) == {"a": 0, "b": 1, "c": 1}


def test_a_genre_below_the_minimum_share_may_get_nothing():
    weights = {"a": 0.9, "b": 0.1}
    assert genre_quotas(weights, 5) == {"a": 5, "b": 0}


def test_the_minimum_rule_never_drops_a_protected_genre_to_zero():
    weights = {"a": 0.15, "b": 0.15, "c": 0.7}
    for limit in range(3, 30):
        quotas = genre_quotas(weights, limit)
        assert all(q >= 1 for q in quotas.values()), (limit, quotas)
        assert sum(quotas.values()) == limit


def test_the_minimum_rule_ties_between_donors_are_deterministic():
    weights = {"a": 0.15, "b": 0.425, "c": 0.425}
    # raw 0.6, 1.7, 1.7: b and c take the leftover slots -> 0, 2, 2. Both can
    # donate and weigh the same, so the later name (c) gives one to a.
    assert apportion(weights, 4) == {"a": 0, "b": 2, "c": 2}
    assert genre_quotas(weights, 4) == {"a": 1, "b": 2, "c": 1}
    assert genre_quotas(weights, 4) == genre_quotas(dict(reversed(weights.items())), 4)


# --- the Slipknot + Dua Lipa case -------------------------------------------------------------


def mixed_rows() -> list[DatasetRow]:
    # Pop sits near the mean mood of the Side A, metal farther away.
    return genre_rows("pop", 12, shift=0.0) + genre_rows("metal", 12)


@pytest.mark.parametrize("intent", TIERED)
def test_metal_and_pop_split_roughly_in_half(intent):
    result = run(side_a_of({"metal": 1, "pop": 1}), intent, mixed_rows(), limit=8)
    assert assigned(result) == {"metal": 4, "pop": 4}
    assert buckets(result) == [Bucket.SAME] * 8


@pytest.mark.parametrize("intent", TIERED)
def test_by_mood_alone_the_pop_rows_would_win(intent):
    """Guards the fixture: every pop row is closer than every metal row, so the
    old fill (one `same` bucket, ranked by mood) returned all pop here."""
    result = run(side_a_of({"metal": 1, "pop": 1}), intent, mixed_rows(), limit=24)
    pop = [e.score for e in result.entries if e.row.dataset_id.startswith("po")]
    metal = [e.score for e in result.entries if e.row.dataset_id.startswith("me")]
    assert len(pop) == len(metal) == 12
    assert max(pop) < min(metal)


def test_the_split_follows_the_weights():
    side_a = side_a_of({"metal": 3, "pop": 2})
    result = run(side_a, Intent.SAME_VIBE, mixed_rows(), limit=10)
    assert assigned(result) == {"metal": 6, "pop": 4}


def test_a_light_genre_at_the_minimum_share_keeps_one_slot():
    # 1 metal and 5 pop tracks: metal weighs 1/6 and raw quotas are 0.5 / 2.5.
    side_a = side_a_of({"metal": 1, "pop": 5})
    result = run(side_a, Intent.SAME_VIBE, mixed_rows(), limit=3)
    assert assigned(result) == {"metal": 1, "pop": 2}


def test_a_genre_below_the_minimum_share_can_be_left_out():
    side_a = side_a_of({"metal": 1, "pop": 9})
    result = run(side_a, Intent.SAME_VIBE, mixed_rows(), limit=4)
    assert assigned(result) == {"pop": 4}


def test_notes_name_the_assigned_genre():
    result = run(
        side_a_of({"metal": 1, "pop": 1}),
        Intent.SAME_VIBE,
        mixed_rows(),
        limit=8,
        smooth=True,
    )
    notes = [e.explainability_note for e in result.entries]
    assert sum("Same Vibe: metal like your Side A" in n for n in notes) == 4
    assert sum("Same Vibe: pop like your Side A" in n for n in notes) == 4


def test_deep_cut_notes_name_the_assigned_genre():
    result = run(
        side_a_of({"metal": 1, "pop": 1}),
        Intent.DEEP_CUT_DISCOVERY,
        mixed_rows(),
        limit=8,
        smooth=True,
    )
    notes = [e.explainability_note for e in result.entries]
    assert sum(n.startswith("Deep Cut: metal from an artist") for n in notes) == 4
    assert sum(n.startswith("Deep Cut: pop from an artist") for n in notes) == 4


def test_smoothed_output_interleaves_the_genres_without_extra_work():
    rows = [
        r.model_copy(update={"tempo": 100.0 + 2 * i})
        for i, r in enumerate(mixed_rows())
    ]
    result = run(
        side_a_of({"metal": 1, "pop": 1}), Intent.SAME_VIBE, rows, limit=8, smooth=True
    )
    order = [e.match.genre for e in result.entries]
    assert set(order) == {"metal", "pop"}
    assert order != sorted(order)


def test_the_selection_order_is_proportional_for_any_prefix():
    result = run(
        side_a_of({"metal": 1, "pop": 1}), Intent.SAME_VIBE, mixed_rows(), limit=8
    )
    firsts = Counter(e.match.genre for e in result.entries[:4])
    assert firsts == {"metal": 2, "pop": 2}
    # Inside a genre the order is by score.
    metal = [e.score for e in result.entries if e.match.genre == "metal"]
    assert metal == sorted(metal)


# --- redistribution ---------------------------------------------------------------------------


@pytest.mark.parametrize("intent", TIERED)
def test_unused_slots_go_to_the_other_side_a_genres(intent):
    rows = genre_rows("pop", 12) + genre_rows("metal", 2)
    result = run(side_a_of({"metal": 1, "pop": 1}), intent, rows, limit=8)
    assert assigned(result) == {"metal": 2, "pop": 6}


def test_redistribution_splits_by_weight_with_largest_remainder():
    # Weights metal .5, pop .3, rock .2. Metal has one row, so 4 slots are
    # left over. Pop and rock share them 0.6 / 0.4: 2.4 / 1.6 -> 2 + 1, and the
    # last slot goes to the larger remainder (rock).
    rows = genre_rows("metal", 1) + genre_rows("pop", 12) + genre_rows("rock", 12)
    side_a = side_a_of({"metal": 5, "pop": 3, "rock": 2})
    result = run(side_a, Intent.SAME_VIBE, rows, limit=10)
    assert assigned(result) == {"metal": 1, "pop": 5, "rock": 4}


def test_redistribution_repeats_until_no_genre_can_take_more():
    # Rock has 3 rows: its share of the first round is capped, and the rest goes on.
    rows = genre_rows("metal", 1) + genre_rows("pop", 12) + genre_rows("rock", 3)
    side_a = side_a_of({"metal": 5, "pop": 3, "rock": 2})
    result = run(side_a, Intent.SAME_VIBE, rows, limit=10)
    assert assigned(result) == {"metal": 1, "pop": 6, "rock": 3}
    assert buckets(result) == [Bucket.SAME] * 10


def test_quotas_are_not_forced_when_every_genre_has_enough():
    result = run(
        side_a_of({"metal": 1, "pop": 1}),
        Intent.SAME_VIBE,
        genre_rows("pop", 12) + genre_rows("metal", 12),
        limit=7,
    )
    assert assigned(result) == {"metal": 4, "pop": 3}


# --- related and other ------------------------------------------------------------------------


def test_related_prefers_the_relatives_of_the_genre_that_ran_short():
    # Pop fills its quota exactly, metal does not: rock (metal's relative) comes
    # before electronic (pop's relative) even though electronic is closer.
    rows = (
        genre_rows("metal", 1)
        + genre_rows("pop", 2)
        + genre_rows("electronic", 3)
        + genre_rows("rock", 3, shift=0.1)
    )
    result = run(side_a_of({"metal": 1, "pop": 1}), Intent.SAME_VIBE, rows, limit=4)
    assert assigned(result) == {"metal": 1, "pop": 2}
    tail = result.entries[3:]
    assert [e.match.bucket for e in tail] == [Bucket.RELATED]
    assert tail[0].row.dataset_id.startswith("ro")
    near = run(side_a_of({"metal": 1, "pop": 1}), Intent.SAME_VIBE, rows, limit=40)
    electronic = [e.score for e in near.entries if e.row.dataset_id.startswith("el")]
    rock = [e.score for e in near.entries if e.row.dataset_id.startswith("ro")]
    assert max(electronic) < min(rock)


def test_any_related_candidate_follows_the_preferred_ones():
    rows = (
        genre_rows("metal", 1)
        + genre_rows("pop", 2)
        + genre_rows("electronic", 3)
        + genre_rows("rock", 1, shift=0.1)
    )
    result = run(side_a_of({"metal": 1, "pop": 1}), Intent.SAME_VIBE, rows, limit=6)
    tail = [e.row.dataset_id[:2] for e in result.entries[3:]]
    assert tail == ["ro", "el", "el"]


def test_the_heavier_short_genre_gets_its_relatives_first():
    rows = (
        genre_rows("metal", 1)
        + genre_rows("pop", 1)
        + genre_rows("electronic", 2)
        + genre_rows("rock", 2, shift=0.1)
    )
    # Pop outweighs metal (2 tracks to 1): electronic (pop's relative) leads.
    result = run(side_a_of({"metal": 1, "pop": 2}), Intent.SAME_VIBE, rows, limit=4)
    tail = [e.row.dataset_id[:2] for e in result.entries[2:]]
    assert tail == ["el", "el"]


def test_other_is_used_last():
    rows = (
        genre_rows("metal", 1)
        + genre_rows("pop", 1)
        + genre_rows("rock", 1)
        + genre_rows("jazz", 4)
    )
    result = run(side_a_of({"metal": 1, "pop": 1}), Intent.SAME_VIBE, rows, limit=6)
    assert buckets(result) == [
        Bucket.SAME,
        Bucket.SAME,
        Bucket.RELATED,
        Bucket.OTHER,
        Bucket.OTHER,
        Bucket.OTHER,
    ]


def test_an_other_note_is_true_only_when_every_side_a_genre_is_used_up():
    rows = genre_rows("metal", 2) + genre_rows("pop", 2) + genre_rows("jazz", 4)
    result = run(
        side_a_of({"metal": 1, "pop": 1}), Intent.SAME_VIBE, rows, limit=6, smooth=True
    )
    assert assigned(result) == {"metal": 2, "pop": 2}
    others = [e for e in result.entries if e.match.bucket is Bucket.OTHER]
    assert len(others) == 2
    assert all("no metal tracks left" in e.explainability_note for e in others)


# --- caps and exclusions inside the quotas ----------------------------------------------------


def test_the_per_artist_cap_applies_inside_a_quota():
    rows = [
        row(f"mx{i}", ["metal"], artist="Same Band", energy=0.82, valence=0.4)
        for i in range(5)
    ] + genre_rows("metal", 6) + genre_rows("pop", 12)
    result = run(side_a_of({"metal": 1, "pop": 1}), Intent.SAME_VIBE, rows, limit=8)
    bands = Counter(e.row.artist for e in result.entries)
    assert bands["Same Band"] == 2
    assert assigned(result) == {"metal": 4, "pop": 4}


def test_deep_cut_keeps_one_track_per_artist_inside_a_quota():
    rows = [
        row(f"mx{i}", ["metal"], artist="Same Band", energy=0.82, valence=0.4)
        for i in range(5)
    ] + genre_rows("metal", 6) + genre_rows("pop", 12)
    result = run(
        side_a_of({"metal": 1, "pop": 1}), Intent.DEEP_CUT_DISCOVERY, rows, limit=8
    )
    assert max(Counter(e.row.artist for e in result.entries).values()) == 1
    assert assigned(result) == {"metal": 4, "pop": 4}


def test_the_artist_cap_is_shared_across_genres():
    # One artist has rows in both genres: the cap counts them together.
    rows = (
        [row(f"bm{i}", ["metal"], artist="Both", energy=0.9, valence=0.25) for i in range(3)]
        + [row(f"bp{i}", ["pop"], artist="Both", energy=0.7, valence=0.8) for i in range(3)]
        + genre_rows("metal", 6)
        + genre_rows("pop", 6)
    )
    result = run(side_a_of({"metal": 1, "pop": 1}), Intent.SAME_VIBE, rows, limit=10)
    assert Counter(e.row.artist for e in result.entries)["Both"] <= 2


def test_deep_cut_excludes_every_side_a_artist_inside_a_quota():
    rows = genre_rows("pop", 12) + genre_rows("metal", 12)
    banned = rows[0].artist
    side_a = side_a_of({"metal": 1, "pop": 1})
    side_a[0] = track(banned, "Another Song", ["metal"], feats(*MOODS["metal"]))
    result = run(side_a, Intent.DEEP_CUT_DISCOVERY, rows, limit=8)
    assert banned not in {e.row.artist for e in result.entries}


def test_side_a_titles_stay_excluded_inside_a_quota():
    rows = genre_rows("pop", 12) + genre_rows("metal", 12)
    side_a = side_a_of({"metal": 1, "pop": 1})
    side_a[1] = track(rows[12].artist, rows[12].title, ["pop"], feats(*MOODS["pop"]))
    result = run(side_a, Intent.SAME_VIBE, rows, limit=8)
    assert rows[12].dataset_id not in ids(result)


# --- single genre and empty profile -----------------------------------------------------------

# Results of the bucket-by-bucket fill that quotas replaced, on `single_genre_rows`.
BEFORE_SAME_VIBE = {
    8: ["m00", "m01", "m03", "m04", "m05", "m06", "m07", "m08"],
    14: [
        "m00", "m01", "m03", "m04", "m05", "m06", "m07", "m08", "m09",
        "r00", "r01", "r02", "r03", "r04",
    ],
    22: [
        "m00", "m01", "m03", "m04", "m05", "m06", "m07", "m08", "m09",
        "r00", "r01", "r02", "r03", "r04", "r05",
        "p00", "p01", "p02", "p03", "p04", "p05",
    ],
}
BEFORE_DEEP_CUT = {
    8: ["m00", "m03", "m04", "m05", "m06", "m07", "m08", "m09"],
    14: [
        "m00", "m03", "m04", "m05", "m06", "m07", "m08", "m09",
        "r00", "r01", "r02", "r03", "r04", "r05",
    ],
    22: [
        "m00", "m03", "m04", "m05", "m06", "m07", "m08", "m09",
        "r00", "r01", "r02", "r03", "r04", "r05",
        "p00", "p01", "p02", "p03", "p04", "p05",
    ],
}


@pytest.mark.parametrize("limit", [8, 14, 22])
def test_a_single_genre_matches_the_previous_same_vibe_ranking(limit):
    result = run(single_genre_side_a(), Intent.SAME_VIBE, single_genre_rows(), limit)
    assert ids(result) == BEFORE_SAME_VIBE[limit]


@pytest.mark.parametrize("limit", [8, 14, 22])
def test_a_single_genre_matches_the_previous_deep_cut_ranking(limit):
    result = run(
        single_genre_side_a(), Intent.DEEP_CUT_DISCOVERY, single_genre_rows(), limit
    )
    assert ids(result) == BEFORE_DEEP_CUT[limit]


def test_a_single_genre_keeps_the_fallback_buckets_in_order():
    result = run(single_genre_side_a(), Intent.SAME_VIBE, single_genre_rows(), 22)
    assert buckets(result) == [Bucket.SAME] * 9 + [Bucket.RELATED] * 6 + [Bucket.OTHER] * 6


@pytest.mark.parametrize("intent", TIERED)
def test_an_empty_profile_keeps_the_distance_ranking(intent):
    side_a = [track("Nobody", "Nothing", [], feats(*MOODS["metal"]))]
    result = run(side_a, intent, mixed_rows(), limit=8)
    assert not result.genre_profile
    assert all(e.match is None for e in result.entries)
    if intent is Intent.SAME_VIBE:
        scores = [e.score for e in result.entries]
        assert scores == sorted(scores)
        assert set(Counter(e.row.dataset_id[:2] for e in result.entries)) == {"me"}


# --- determinism and pool ---------------------------------------------------------------------


@pytest.mark.parametrize("intent", TIERED)
def test_results_are_deterministic_whatever_the_row_order(intent):
    rows = mixed_rows() + genre_rows("rock", 6) + genre_rows("jazz", 4)
    shuffled = list(rows)
    random.Random(7).shuffle(shuffled)
    side_a = side_a_of({"metal": 1, "pop": 1})
    first = run(side_a, intent, rows, limit=10)
    assert ids(first) == ids(run(side_a, intent, rows, limit=10))
    assert ids(first) == ids(run(side_a, intent, shuffled, limit=10))


def test_quota_rows_beyond_the_distance_pool_are_still_found():
    # 400 pop rows sit next to the profile, 3 metal rows far away (past the
    # 300-row pool). Metal still gets its quota.
    pop = [
        row(f"pp{i:03d}", ["pop"], energy=0.8, valence=0.55 + 0.0001 * i, tempo=130.0)
        for i in range(400)
    ]
    metal = [
        row(f"mm{i}", ["metal"], energy=1.0, valence=0.0, tempo=200.0) for i in range(3)
    ]
    result = run(side_a_of({"metal": 1, "pop": 1}), Intent.SAME_VIBE, pop + metal, limit=4)
    assert assigned(result) == {"metal": 2, "pop": 2}


def test_plot_twist_is_unchanged():
    twists = [
        row(f"tw{i}", ["jazz"], energy=0.8, valence=0.95, tempo=129.0) for i in range(4)
    ]
    result = run(
        side_a_of({"metal": 1, "pop": 1}),
        Intent.PLOT_TWIST,
        mixed_rows() + twists,
        limit=4,
    )
    assert ids(result) == ["tw0", "tw1", "tw2", "tw3"]
    assert all(e.match.bucket is None for e in result.entries)


# --- the log field ----------------------------------------------------------------------------


def candidate(genre: str | None, bucket: Bucket | None = Bucket.SAME) -> SideBCandidate:
    match = GenreMatch(bucket, genre, genre) if bucket is not None else None
    return SideBCandidate(row=row("x", ["pop"]), score=0.0, match=match)


def test_the_quota_log_field_counts_same_picks_per_assigned_genre():
    fitted = [candidate("pop")] * 4 + [candidate("metal")] * 4
    assert _format_quota(fitted) == "metal:4,pop:4"


def test_the_quota_log_field_orders_by_count_then_name():
    fitted = [candidate("rock")] + [candidate("pop")] * 3 + [candidate("metal")]
    assert _format_quota(fitted) == "pop:3,metal:1,rock:1"


def test_the_quota_log_field_ignores_related_other_and_matchless_picks():
    fitted = [
        candidate("rock", Bucket.RELATED),
        candidate(None, Bucket.OTHER),
        candidate(None, None),
    ]
    assert _format_quota(fitted) == "none"
    assert _format_quota([]) == "none"


def test_fill_by_quota_counts_tracks_an_earlier_language_tier_already_took():
    artists = ["a", "a", "b"]

    class View:
        def artist_key_at(self, position: int) -> str:
            return artists[position]

        def genres_at(self, position: int) -> frozenset[str]:
            return frozenset({"metal"})

    matches = {i: GenreMatch(Bucket.SAME, "metal", "metal", 1.0) for i in range(3)}
    ranked = [(0, 0.1), (1, 0.2), (2, 0.3)]
    profile = GenreProfile({"metal": 1.0})
    fresh = fill_by_quota(ranked, matches, profile, View(), 1, 3)
    assert [position for position, _ in fresh.picked] == [0, 2]
    seeded = fill_by_quota(ranked, matches, profile, View(), 1, 3, {"a": 1})
    assert [position for position, _ in seeded.picked] == [2]
