"""Live pools per intent: composition, strict Deep Cut exclusion, Plot Twist contrast."""

import random

import pytest
from discovery_helpers import (
    FakeProvider,
    ScriptedRandom,
    dtrack,
    metal_rows,
    related,
)
from test_engine import drow
from test_recommend_side_b import playable

from app.dataset import FeatureIndex
from app.dataset.deezer_genres import DEEZER_GENRES
from app.dataset.heuristics import GENRE_PRIORS
from app.models.track import Source
from app.recommender import VectorIndex
from app.recommender.discovery import AUDIUS_GENRES
from app.recommender.estimate import genre_estimate
from app.recommender.genres import GenreProfile
from app.recommender.live_pool import (
    CONTRAST_TIE_WINDOW,
    OWN_TOP_PER_ARTIST,
    LivePick,
    LivePool,
    build_pool,
    choose_contrast_genre,
    choose_contrast_genres,
    popularity_percentiles,
    side_a_artists,
)
from app.recommender.models import Context, Intent, Origin

SAME = Intent.SAME_VIBE
DEEP = Intent.DEEP_CUT_DISCOVERY
TWIST = Intent.PLOT_TWIST

METAL_PROFILE = {"energy": 0.9, "valence": 0.3, "tempo": 140.0}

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


def indexes(data_rows=None):
    data = data_rows if data_rows is not None else rows()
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
                dtrack("4", "Slipknot", "Wait and Bleed", rank=700000),
                dtrack("5", "Slipknot", "Snuff", rank=600000),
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
        charts={
            "metal": [
                dtrack("41", "Chart Band A", "Chart One", rank=900000),
                dtrack("42", "Chart Band B", "Chart Two", rank=800000),
                dtrack("43", "Chart Band C", "Chart Three", rank=200000),
                dtrack("44", "Chart Band D", "Chart Four", rank=100000),
            ]
        },
        trending={
            "metal": [
                dtrack("a1", "Indie Metal", "Garage Riff", rank=40, source=Source.AUDIUS, tags=["Metal"]),
                dtrack("a2", "Other Indie", "Basement", rank=7, source=Source.AUDIUS, tags=["Metal"]),
            ]
        },
        itunes={
            "Korn": [dtrack("i1", "Korn", "Itunes Korn Song", rank=None, source=Source.ITUNES)],
            "Drowning Pool": [
                dtrack("i2", "Drowning Pool", "Itunes Pool Song", rank=None, source=Source.ITUNES)
            ],
            "Avenged Sevenfold": [
                dtrack("i3", "Avenged Sevenfold", "Itunes Avenged Song", rank=None, source=Source.ITUNES)
            ],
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
    data_rows=None,
    genres=None,
) -> LivePool:
    vector_index, feature_index = indexes(data_rows)
    return await build_pool(
        intent,
        side_a or slipknot_side_a(),
        provider,
        rng or ScriptedRandom(),
        vector_index=vector_index,
        feature_index=feature_index,
        profile=profile or METAL_PROFILE,
        genre_profile=GenreProfile(genres if genres is not None else {"metal": 1.0}),
        artist_sample=sample,
    )


def titles(pool: LivePool) -> list[str]:
    return [p.track.title for p in pool.picks]


def sources(pool: LivePool) -> set[Source]:
    return {p.track.source for p in pool.picks}


def contexts(pool: LivePool) -> dict[str, Context]:
    return {p.track.title: p.candidate.live.context for p in pool.picks}


# --- Same Vibe ------------------------------------------------------------------


async def test_same_vibe_pool_mixes_related_own_genre_and_every_source():
    pool = await pool_for(SAME, metal_provider())
    by_title = contexts(pool)
    # Related artists' top tracks.
    assert by_title["Blind"] is Context.RELATED
    assert by_title["Bodies"] is Context.RELATED
    # A few of the Side A artist's own tracks.
    assert by_title["Duality"] is Context.OWN
    # Genre chart (Deezer) and trending list (Audius).
    assert by_title["Chart One"] is Context.GENRE
    assert by_title["Garage Riff"] is Context.GENRE
    # One related artist's songs on iTunes.
    assert sources(pool) == {Source.DEEZER, Source.AUDIUS, Source.ITUNES}
    assert all(p.candidate.origin is Origin.LIVE for p in pool.picks)


async def test_same_vibe_uses_one_request_of_each_kind_it_needs():
    provider = metal_provider()
    await pool_for(SAME, provider, rng=ScriptedRandom(ints=(2,)))
    kinds = provider.kinds()
    assert kinds["find"] == 1 and kinds["related"] == 1
    assert kinds["chart"] == 1 and kinds["trending"] == 1 and kinds["itunes"] == 1
    # Own top tracks (1) plus two related artists (2).
    assert kinds["top"] == 3


async def test_own_tracks_are_a_small_share():
    pool = await pool_for(SAME, metal_provider())
    own = [p for p in pool.picks if p.candidate.live.context is Context.OWN]
    assert 0 < len(own) <= OWN_TOP_PER_ARTIST
    assert len(own) < len(pool.picks) / 2


async def test_side_a_tracks_never_enter_the_pool():
    pool = await pool_for(SAME, metal_provider())
    assert "Psychosocial (Remastered)" not in titles(pool)
    assert not any(p.track.title == "Psychosocial" for p in pool.picks)


async def test_same_vibe_notes_name_the_side_a_artist_not_the_picks():
    pool = await pool_for(SAME, metal_provider())
    related_picks = [p for p in pool.picks if p.candidate.live.context is Context.RELATED]
    assert related_picks
    assert {p.candidate.live.artist for p in related_picks} == {"Slipknot"}


async def test_genre_picks_carry_their_chart_genre():
    pool = await pool_for(SAME, metal_provider())
    chart = next(p for p in pool.picks if p.track.title == "Chart One")
    assert chart.candidate.live.genre == "metal"
    assert chart.candidate.live.inferred_genres == {"metal"}


async def test_a_related_artist_inherits_its_own_dataset_genres():
    pool = await pool_for(SAME, metal_provider())
    by_title = {p.track.title: p.candidate.live for p in pool.picks}
    # Korn is in the dataset as alternative, Drowning Pool is not.
    assert by_title["Blind"].inferred_genres == {"alternative"}
    assert by_title["Bodies"].inferred_genres == {"metal"}


async def test_the_cascade_gives_each_pick_a_tier_and_an_estimated_tempo():
    pool = await pool_for(SAME, metal_provider())
    by_title = {p.track.title: p for p in pool.picks}
    assert by_title["Blind"].candidate.live.tier == "artist"
    assert by_title["Bodies"].candidate.live.tier == "genre"
    assert by_title["Bodies"].candidate.tempo_estimated is True


async def test_an_exact_dataset_match_is_not_estimated():
    data = [*rows(), drow("x1", artist="Drowning Pool", title="Bodies", tags=["metal"])]
    pool = await pool_for(SAME, metal_provider(), data_rows=data)
    pick = next(p for p in pool.picks if p.track.title == "Bodies")
    assert pick.candidate.live.tier == "exact"
    assert pick.candidate.tempo_estimated is False


async def test_same_vibe_without_genres_still_uses_artist_sources():
    provider = metal_provider()
    pool = await pool_for(SAME, provider, genres={})
    assert provider.kinds()["chart"] == 0 and provider.kinds()["trending"] == 0
    assert "Blind" in titles(pool)


# --- Deep Cut ---------------------------------------------------------------------


async def test_deep_cut_uses_related_artists_and_genre_deep_cuts_only():
    provider = metal_provider()
    pool = await pool_for(DEEP, provider)
    by_title = contexts(pool)
    assert by_title["Blind"] is Context.RELATED
    assert by_title["Chart Three"] is Context.GENRE
    # The Side A artist's own tracks are never fetched.
    assert ("top", "117") not in provider.calls
    assert not any(p.candidate.live.context is Context.OWN for p in pool.picks)
    assert not any(p.track.artist == "Slipknot" for p in pool.picks)


async def test_deep_cut_chart_keeps_only_the_lower_half_by_rank():
    pool = await pool_for(DEEP, metal_provider())
    chart = {t for t in titles(pool) if t.startswith("Chart ")}
    # Ranks 900k, 800k, 200k, 100k: the median is 500k.
    assert chart == {"Chart Three", "Chart Four"}


async def test_deep_cut_flags_lesser_heard_below_the_median_of_each_source():
    pool = await pool_for(DEEP, metal_provider())
    flags = {p.track.title: p.candidate.live.lesser_heard for p in pool.picks}
    assert flags["Garage Riff"] is False and flags["Basement"] is True
    deezer = sorted(
        (p.rank, p.candidate.live.lesser_heard)
        for p in pool.picks
        if p.track.source is Source.DEEZER
    )
    ranks = [r for r, _ in deezer]
    middle = sorted(ranks)[len(ranks) // 2]
    assert all(flag == (rank < _median(ranks)) for rank, flag in deezer), middle
    # iTunes has no popularity, so nothing is flagged.
    assert not any(
        p.candidate.live.lesser_heard for p in pool.picks if p.track.source is Source.ITUNES
    )


def _median(values):
    import statistics

    return statistics.median(values)


@pytest.mark.parametrize(
    "credit",
    [
        "Someone feat. Slipknot",
        "Someone ft. Slipknot",
        "Someone featuring Slipknot",
        "Slipknot & Someone",
        "Someone, Slipknot",
        "Someone x Slipknot",
        "SLIPKNOT",
        "Someone (feat. Slipknot)",
    ],
)
async def test_deep_cut_excludes_a_side_a_artist_anywhere_in_the_credit(credit):
    provider = metal_provider(
        tops={"1327": [dtrack("90", credit, "Collab Song"), dtrack("91", "Korn", "Clean Song")]}
    )
    pool = await pool_for(DEEP, provider, rng=ScriptedRandom(ints=(2,)))
    assert "Collab Song" not in titles(pool)
    assert "Clean Song" in titles(pool)


async def test_deep_cut_excludes_every_credit_of_a_multi_artist_side_a():
    side_a = [playable(Source.DEEZER, "sa2", "Slipknot & Elton John", "Duet")]
    provider = metal_provider(
        charts={
            # The lower half by rank (1, 2, 3) is kept, the rest is filler.
            "metal": [
                dtrack("60", "Elton John", "Solo Elton", rank=1),
                dtrack("61", "Elton John feat. Someone", "Elton Feat", rank=2),
                dtrack("62", "Fine Band", "Fine Song", rank=3),
                dtrack("63", "Filler A", "Filler A", rank=100),
                dtrack("64", "Filler B", "Filler B", rank=101),
                dtrack("65", "Filler C", "Filler C", rank=102),
            ]
        },
        related={},
    )
    pool = await pool_for(DEEP, provider, side_a=side_a)
    assert "Fine Song" in titles(pool)
    assert not {"Solo Elton", "Elton Feat"} & set(titles(pool))


async def test_deep_cut_skips_related_artists_that_are_on_side_a():
    side_a = [
        playable(Source.DEEZER, "sa1", "Slipknot", "Psychosocial"),
        playable(Source.DEEZER, "sa3", "Korn", "Freak on a Leash"),
    ]
    provider = metal_provider(artists={"Slipknot": "117", "Korn": "1327"})
    pool = await pool_for(DEEP, provider, side_a=side_a, rng=ScriptedRandom(ints=(2,)))
    assert ("top", "1327") not in provider.calls
    assert not any(p.track.artist == "Korn" for p in pool.picks)


async def test_same_vibe_may_use_a_related_artist_that_is_on_side_a():
    side_a = [
        playable(Source.DEEZER, "sa1", "Slipknot", "Psychosocial"),
        playable(Source.DEEZER, "sa3", "Korn", "Freak on a Leash"),
    ]
    provider = metal_provider(artists={"Slipknot": "117", "Korn": "1327"})
    pool = await pool_for(SAME, provider, side_a=side_a, rng=ScriptedRandom(ints=(2,)))
    assert ("top", "1327") in provider.calls
    assert "Blind" in titles(pool)


# --- Audius BPM -------------------------------------------------------------------


def bpm_pick(pool: LivePool, title: str) -> LivePick:
    return next(p for p in pool.picks if p.track.title == title)


async def audius_pool(*tracks):
    provider = metal_provider(trending={"metal": list(tracks)}, charts={})
    return await pool_for(SAME, provider)


def audius(native: str, title: str, bpm=None):
    return dtrack(native, f"Indie {native}", title, source=Source.AUDIUS, tags=["Metal"], bpm=bpm)


async def test_an_audius_bpm_is_the_measured_tempo_and_is_not_estimated():
    pool = await audius_pool(audius("a1", "Measured", 120), audius("a2", "Unmeasured"))
    measured, unmeasured = bpm_pick(pool, "Measured"), bpm_pick(pool, "Unmeasured")
    assert measured.candidate.row.tempo == 120.0
    assert measured.candidate.tempo_estimated is False
    # Without a BPM the genre's typical tempo stays, flagged as an estimate.
    assert unmeasured.candidate.row.tempo == GENRE_PRIORS["metal"].tempo
    assert unmeasured.candidate.tempo_estimated is True


@pytest.mark.parametrize(
    "raw,expected",
    [
        (300, 150.0),  # metal runs 65-190: half of 300 is inside, so it is halved
        (35, 70.0),  # doubled into the range
        (30, 60.0),  # doubling still falls outside the range: folded into 60-200
        (400, 200.0),  # plausible raw BPM, halving lands outside: folded down to 200
    ],
)
async def test_an_audius_bpm_gets_the_genre_range_correction_and_the_fold(raw, expected):
    pool = await audius_pool(audius("a1", "Odd", raw))
    pick = bpm_pick(pool, "Odd")
    assert pick.candidate.row.tempo == expected
    assert pick.candidate.tempo_estimated is False


@pytest.mark.parametrize("raw", [10, 1000])
async def test_an_implausible_audius_bpm_is_ignored(raw):
    pool = await audius_pool(audius("a1", "Bad", raw))
    pick = bpm_pick(pool, "Bad")
    assert pick.candidate.row.tempo == GENRE_PRIORS["metal"].tempo
    assert pick.candidate.tempo_estimated is True


async def test_the_bpm_feeds_the_genre_estimate_of_energy_and_valence():
    pool = await audius_pool(audius("a1", "Slow", 70), audius("a2", "Fast", 180))
    slow, fast = bpm_pick(pool, "Slow").candidate.row, bpm_pick(pool, "Fast").candidate.row
    assert slow.valence < fast.valence and slow.energy < fast.energy


async def test_a_deezer_track_never_gets_a_measured_tempo():
    pool = await pool_for(SAME, metal_provider())
    chart = bpm_pick(pool, "Chart One")
    assert chart.candidate.tempo_estimated is True


async def test_an_exact_dataset_match_keeps_its_row_features_but_takes_the_audius_tempo():
    data = [*rows(), drow("x2", artist="Indie a1", title="Known", tags=["metal"], valence=0.2, tempo=150.0)]
    provider = metal_provider(trending={"metal": [audius("a1", "Known", 100)]}, charts={})
    pool = await pool_for(SAME, provider, data_rows=data)
    pick = bpm_pick(pool, "Known")
    assert pick.candidate.live.tier == "exact"
    assert pick.candidate.row.valence == 0.2
    assert pick.candidate.row.tempo == 100.0


# --- Plot Twist -------------------------------------------------------------------


def contrast_provider(**overrides) -> FakeProvider:
    config = dict(
        charts={
            "latin": [dtrack("l1", "Latin Star", "Baila", rank=5), dtrack("l2", "Other Latin", "Fiesta")],
            "reggae": [dtrack("r1", "Reggae Man", "Sunshine", rank=6)],
        },
        trending={
            "latin": [dtrack("al1", "Indie Latin", "Verano", source=Source.AUDIUS, rank=3)],
            "reggae": [dtrack("ar1", "Indie Reggae", "Island", source=Source.AUDIUS, rank=2)],
        },
    )
    config.update(overrides)
    return FakeProvider(**config)


async def test_plot_twist_pool_comes_from_contrasting_genres():
    provider = contrast_provider()
    pool = await pool_for(TWIST, provider)
    assert pool.contrast_genres == ("latin", "reggae")
    assert {"Baila", "Sunshine", "Verano", "Island"} <= set(titles(pool))
    assert all(p.candidate.live.context is Context.CONTRAST for p in pool.picks)
    kinds = provider.kinds()
    assert kinds["chart"] == 2 and kinds["trending"] == 2
    # No artist lookups at all.
    assert kinds["find"] == 0 and kinds["related"] == 0 and kinds["top"] == 0


async def test_plot_twist_picks_one_or_two_genres_by_rng():
    one = await pool_for(TWIST, contrast_provider(), rng=ScriptedRandom(ints=(1,)))
    assert one.contrast_genres == ("latin",)
    two = await pool_for(TWIST, contrast_provider(), rng=ScriptedRandom(ints=(2,)))
    assert len(two.contrast_genres) == 2


async def test_plot_twist_keeps_only_tracks_that_pass_the_valence_contrast():
    # Slipknot is in the dataset at valence 0.3: a "Slipknot" track in a latin
    # chart is estimated at 0.3 (artist tier), no contrast with the profile.
    provider = contrast_provider(
        charts={"latin": [dtrack("l9", "Slipknot", "Latin Slipknot"), dtrack("l1", "Latin Star", "Baila")]}
    )
    pool = await pool_for(TWIST, provider, rng=ScriptedRandom(ints=(1,)))
    assert "Latin Slipknot" not in titles(pool)
    assert "Baila" in titles(pool)
    for pick in pool.picks:
        assert abs(pick.candidate.row.valence - METAL_PROFILE["valence"]) >= 0.3 - 1e-9


async def test_plot_twist_note_info_has_both_genres():
    pool = await pool_for(TWIST, contrast_provider(), rng=ScriptedRandom(ints=(1,)))
    info = pool.picks[0].candidate.live
    assert (info.side_a_genre, info.genre) == ("metal", "latin")


class PickGenre(ScriptedRandom):
    """A `ScriptedRandom` whose tie-break `choice` prefers one named genre."""

    def __init__(self, genre: str, ints: tuple[int, ...] = ()) -> None:
        super().__init__(ints)
        self.genre = genre

    def choice(self, seq):  # type: ignore[override]
        self.calls.append("choice")
        return self.genre if self.genre in seq else seq[0]


MID_PROFILE = {"energy": 0.5, "valence": 0.54, "tempo": 120.0}


def mid_valence_provider(**overrides) -> FakeProvider:
    """Metal tracks seen from a mid-valence profile (0.54): only some contrast.

    Estimated valence by track: with BPM 120 and the Aggressive mood 0.204 (0.336
    from the profile, passes), without a BPM 0.244 (0.296, fails), and a plain
    chart track 0.364 (fails).
    """
    config = dict(
        charts={"metal": [dtrack("c1", "Chart Band", "Plain Chart Song")]},
        trending={
            "metal": [
                dtrack("a1", "Indie A", "Aggressive With Tempo", source=Source.AUDIUS,
                       tags=["Metal", "Aggressive"], bpm=120),
                dtrack("a2", "Indie B", "Aggressive No Tempo", source=Source.AUDIUS,
                       tags=["Metal", "Aggressive"]),
            ]
        },
    )
    config.update(overrides)
    return FakeProvider(**config)


async def test_plot_twist_from_a_mid_valence_profile_builds_a_live_pool():
    provider = mid_valence_provider()
    pool = await pool_for(
        TWIST, provider, rng=PickGenre("metal", ints=(1,)), profile=MID_PROFILE
    )
    assert pool.contrast_genres == ("metal",)
    assert titles(pool) == ["Aggressive With Tempo"]
    assert provider.kinds()["chart"] == 1 and provider.kinds()["trending"] == 1


async def test_plot_twist_keeps_the_track_level_contrast_filter_at_a_mid_profile():
    pool = await pool_for(
        TWIST, mid_valence_provider(), rng=PickGenre("metal", ints=(1,)), profile=MID_PROFILE
    )
    for pick in pool.picks:
        assert abs(pick.candidate.row.valence - MID_PROFILE["valence"]) >= 0.3 - 1e-9
    assert not {"Plain Chart Song", "Aggressive No Tempo"} & set(titles(pool))


async def test_plot_twist_asks_for_genres_even_when_no_track_will_contrast():
    # Nothing in the chart passes, so the pool is empty, and the caller's
    # catalog fallback takes over (see test_side_b_live).
    provider = contrast_provider()
    pool = await pool_for(TWIST, provider, rng=PickGenre("latin", ints=(1,)), profile=MID_PROFILE)
    assert len(pool) == 0
    assert pool.contrast_genres == ("latin",) and provider.kinds()["chart"] == 1


def test_choose_contrast_genre_takes_the_farthest_valence():
    rng = ScriptedRandom()
    # From a very sad profile the happiest genres win; ties are among the top ones.
    genre = choose_contrast_genre(0.1, rng)
    assert GENRE_PRIORS[genre].valence >= 0.7
    # From a happy profile the saddest win (metal and ambient are 0.02 apart).
    assert choose_contrast_genre(0.95, rng) in {"metal", "ambient"}


def test_choose_contrast_genre_ties_use_the_rng_in_name_order():
    # latin and reggae tie at 0.45 from 0.3.
    assert choose_contrast_genre(0.3, ScriptedRandom()) == "latin"

    class Last(ScriptedRandom):
        def choice(self, seq):
            return seq[-1]

    assert choose_contrast_genre(0.3, Last()) == "reggae"


def test_choose_contrast_genre_uses_no_rng_without_a_tie():
    rng = ScriptedRandom()
    # With reggae out, latin is the only genre 0.3 away from a valence of 0.3.
    assert choose_contrast_genre(0.3, rng, exclude=["reggae"]) == "latin"
    assert rng.calls == []


def test_choose_contrast_genre_excludes_given_genres():
    assert choose_contrast_genre(0.3, ScriptedRandom(), exclude=["latin", "reggae"]) != "latin"
    assert choose_contrast_genre(0.3, ScriptedRandom(), exclude=["latin", "reggae"]) not in (
        "latin",
        "reggae",
    )


def test_the_chosen_genre_has_the_largest_distance_with_no_minimum():
    for valence in (0.05, 0.2, 0.3, 0.54, 0.7, 0.85):
        genre = choose_contrast_genre(valence, ScriptedRandom())
        assert genre is not None
        live = set(DEEZER_GENRES.values()) | set(AUDIUS_GENRES)
        best = max(abs(GENRE_PRIORS[g].valence - valence) for g in live)
        assert abs(GENRE_PRIORS[genre].valence - valence) >= best - CONTRAST_TIE_WINDOW - 1e-9


def test_a_mid_valence_profile_still_gets_a_contrasting_genre_below_0_3():
    genre = choose_contrast_genre(0.54, ScriptedRandom())
    assert genre is not None
    assert abs(GENRE_PRIORS[genre].valence - 0.54) < 0.3


def test_mid_valence_ties_are_broken_by_the_rng():
    # metal (0.26), ambient (0.24), latin and reggae (0.21) are within the window.
    picks = {choose_contrast_genre(0.54, PickGenre(g)) for g in ("metal", "reggae", "latin")}
    assert picks == {"metal", "reggae", "latin"}


def test_contrast_genres_have_a_live_source():
    for valence in (0.1, 0.3, 0.9):
        for genre in choose_contrast_genres(valence, ScriptedRandom()):
            assert genre in set(DEEZER_GENRES.values()) | set(AUDIUS_GENRES)


def test_contrast_tie_window_is_small():
    assert 0 < CONTRAST_TIE_WINDOW <= 0.1


def test_choose_contrast_genres_returns_distinct_genres():
    genres = choose_contrast_genres(0.3, ScriptedRandom(ints=(2,)))
    assert len(genres) == len(set(genres)) == 2


# --- the request plan ------------------------------------------------------------------


async def test_the_pool_never_plans_more_requests_than_the_provider_allows():
    provider = metal_provider(cap=5)
    await pool_for(SAME, provider, rng=ScriptedRandom(ints=(2,)))
    assert provider.requests_made <= 5
    assert provider.kinds()["find"] >= 1


async def test_a_cap_of_zero_asks_for_nothing():
    provider = metal_provider(cap=0)
    pool = await pool_for(SAME, provider)
    assert len(pool) == 0 and provider.calls == []


async def test_genre_sources_are_reserved_before_artist_lookups():
    # Only room for 3 requests: two genre sources and one artist lookup.
    provider = metal_provider(cap=2)
    await pool_for(SAME, provider)
    assert provider.kinds()["chart"] == 1 and provider.kinds()["trending"] == 1
    assert provider.kinds()["find"] == 0


async def test_cache_hits_leave_room_in_the_cap():
    provider = metal_provider(cap=20)
    first = await pool_for(SAME, provider, rng=ScriptedRandom(ints=(2,)))
    made = provider.requests_made
    # The same lookups again are all warm: no new real request.
    second = await pool_for(SAME, provider, rng=ScriptedRandom(ints=(2,)))
    assert provider.requests_made == made
    assert provider.cache_hits > 0
    assert titles(second) == titles(first)


async def test_an_empty_catalog_gives_an_empty_pool():
    pool = await pool_for(SAME, FakeProvider())
    assert len(pool) == 0


async def test_no_vector_index_gives_an_empty_pool():
    pool = await build_pool(
        SAME,
        slipknot_side_a(),
        metal_provider(),
        ScriptedRandom(),
        vector_index=None,
        feature_index=None,
        profile=METAL_PROFILE,
        genre_profile=GenreProfile({"metal": 1.0}),
        artist_sample=3,
    )
    assert len(pool) == 0


async def test_a_provider_exception_is_not_hidden_by_the_pool():
    with pytest.raises(RuntimeError):
        await pool_for(SAME, metal_provider(error=RuntimeError("boom")))


async def test_every_random_choice_uses_the_injected_rng(monkeypatch):
    def boom(*args, **kwargs):
        raise AssertionError("the global random module was used")

    for name in ("random", "choice", "choices", "sample", "randint", "randrange", "shuffle"):
        monkeypatch.setattr(random, name, boom)
    for intent, provider in ((SAME, metal_provider()), (DEEP, metal_provider()), (TWIST, contrast_provider())):
        assert len(await pool_for(intent, provider, rng=random.Random(5))) > 0


async def test_the_same_seed_builds_the_same_pool():
    one = await pool_for(SAME, metal_provider(), rng=random.Random(11))
    two = await pool_for(SAME, metal_provider(), rng=random.Random(11))
    assert titles(one) == titles(two)


async def test_sampling_of_side_a_artists_is_bounded_by_the_sample():
    side_a = [
        playable(Source.DEEZER, "a1", "Slipknot", "One"),
        playable(Source.DEEZER, "a2", "Korn", "Two"),
        playable(Source.DEEZER, "a3", "Dua Lipa", "Three"),
    ]
    provider = metal_provider(artists={"Slipknot": "117", "Korn": "1327", "Dua Lipa": "9"})
    await pool_for(SAME, provider, side_a=side_a, sample=2)
    assert provider.kinds()["find"] == 2


# --- helpers -----------------------------------------------------------------------------


def test_side_a_artists_use_the_first_credit_and_the_cascade_genres():
    vector_index, feature_index = indexes()
    side_a = [
        playable(Source.DEEZER, "sa1", "Slipknot feat. Someone", "Psychosocial"),
        playable(Source.DEEZER, "sa2", "slipknot", "Other"),
    ]
    [artist] = side_a_artists(side_a, vector_index, feature_index)
    assert artist.name == "Slipknot"
    assert "metal" in artist.genres


def pick(rank, source=Source.DEEZER, native="1"):
    from app.models.track import Playback, PlaybackType, Track, make_track_id
    from app.recommender.models import SideBCandidate

    track = Track(
        track_id=make_track_id(source, native),
        source=source,
        title=f"T{native}",
        artist="A",
        duration_sec=100,
        playback=Playback(type=PlaybackType.PREVIEW, url="https://cdn.example.com/a.mp3"),
    )
    return LivePick(track, SideBCandidate(row=drow(f"p{native}"), score=0.0), rank)


def test_percentiles_are_per_source_and_ties_share_the_mean_position():
    picks = [
        pick(10, native="1"),
        pick(20, native="2"),
        pick(20, native="3"),
        pick(30, native="4"),
        pick(1_000_000, Source.AUDIUS, "5"),
        pick(5, Source.AUDIUS, "6"),
    ]
    assert popularity_percentiles(picks) == pytest.approx(
        [0.0, 0.5, 0.5, 1.0, 1.0, 0.0]
    )


def test_percentiles_for_missing_and_lone_ranks():
    assert popularity_percentiles([pick(None)]) == [0.5]
    assert popularity_percentiles([pick(7)]) == [0.0]
    assert popularity_percentiles([]) == []
