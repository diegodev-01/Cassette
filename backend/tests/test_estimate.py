"""Side A feature estimation: the cascade, the profile weights and the counts."""

import logging

import pytest
from test_engine import drow, features, track
from test_recommend_side_b import CatalogAdapter, run_service, small_catalog

from app.aggregator.dedup import dedup_key
from app.dataset import FeatureIndex
from app.dataset import heuristics as h
from app.models.track import (
    AudioFeatures,
    Playback,
    PlaybackType,
    Source,
    Track,
    make_track_id,
)
from app.recommender import VectorIndex
from app.recommender import estimate as est
from app.recommender.engine import (
    Intent,
    ProfileCounts,
    _side_a_profile,
    recommend_side_b,
)
from app.recommender.estimate import (
    ARTIST_WEIGHT,
    DEFAULT_WEIGHT,
    EXACT_WEIGHT,
    GENRE_WEIGHT,
    SideAPoint,
    Tier,
    artist_estimate,
    first_artist,
    genre_estimate,
    resolve_side_a_track,
)
from app.recommender.index import artist_key
from app.recommender.vectors import FeaturePoint

URL = "https://cdn.example.com/a.mp3"


def tagged(
    artist: str,
    title: str,
    tags: list[str] | None = None,
    source: Source = Source.DEEZER,
    own: AudioFeatures | None = None,
    n: str = "1",
) -> Track:
    return Track(
        track_id=make_track_id(source, f"{artist}-{title}-{n}".replace(" ", "")),
        source=source,
        title=title,
        artist=artist,
        duration_sec=200,
        playback=Playback(type=PlaybackType.PREVIEW, url=URL),
        tags=tags or [],
        audio_features=own,
    )


@pytest.fixture
def rows():
    return [
        drow("a1", "Nova Tide", energy=0.2, valence=0.3, tempo=80.0, danceability=0.4),
        drow("a2", "Nova Tide", energy=0.6, valence=0.5, tempo=100.0, danceability=None),
        drow("s1", "Simon", energy=0.9, valence=0.9, tempo=150.0, danceability=0.9),
        drow("s2", "Simon & Garfunkel", energy=0.1, valence=0.2, tempo=70.0, danceability=0.1),
        drow("o1", "Other One", energy=0.5, valence=0.5, tempo=120.0, danceability=0.5),
        drow("o2", "Other Two", energy=0.7, valence=0.7, tempo=130.0, danceability=0.7),
    ]


@pytest.fixture
def indexes(rows):
    return VectorIndex.from_rows(rows), FeatureIndex.from_rows(rows)


def resolve(a_track, indexes):
    vector_index, feature_index = indexes
    return resolve_side_a_track(a_track, feature_index, vector_index)


# --- artist splitting --------------------------------------------------------


@pytest.mark.parametrize(
    ("artist", "expected"),
    [
        ("Nova Tide", "Nova Tide"),
        ("Nova Tide, Someone Else", "Nova Tide"),
        ("Nova Tide & Someone", "Nova Tide"),
        ("Nova Tide x Someone", "Nova Tide"),
        ("Nova Tide X Someone", "Nova Tide"),
        ("Nova Tide feat. Someone", "Nova Tide"),
        ("Nova Tide Feat Someone", "Nova Tide"),
        ("Nova Tide ft. Someone", "Nova Tide"),
        ("Nova Tide featuring Someone", "Nova Tide"),
        ("Nova Tide (feat. Someone)", "Nova Tide"),
        ("Nova Tide [ft. Someone]", "Nova Tide"),
        ("Nova Tide,Someone", "Nova Tide"),
        ("Nova Tide & A, B", "Nova Tide"),
        # No separator: the string is unchanged. Words that merely contain a
        # separator are not split.
        ("Soft Cell", "Soft Cell"),
        ("Dexter", "Dexter"),
        ("Lofty", "Lofty"),
        ("Max", "Max"),
        ("", ""),
    ],
)
def test_first_artist(artist, expected):
    assert first_artist(artist) == expected


def test_splitting_never_touches_the_dedup_key():
    # The artist fallback splits. `dedup_key` does not, so the exclusion of
    # Side A tracks and the exact lookup keep working as before.
    assert dedup_key("Nova Tide feat. Someone", "Song") != dedup_key("Nova Tide", "Song")


# --- exact tier ----------------------------------------------------------------


def test_exact_from_the_tracks_own_features(indexes):
    resolved = resolve(tagged("Nobody", "Song", own=features(0.3, 0.4, 111.0)), indexes)
    assert resolved.tier is Tier.EXACT
    assert resolved.point == FeaturePoint(0.3, 0.4, 111.0, None)


def test_exact_from_a_dataset_match_uses_the_row_danceability(indexes):
    resolved = resolve(tagged("Other One", "Title o1"), indexes)
    assert resolved.tier is Tier.EXACT
    assert resolved.point == FeaturePoint(0.5, 0.5, 120.0, 0.5)


def test_exact_with_own_features_still_takes_danceability_from_the_row(indexes):
    resolved = resolve(tagged("Other One", "Title o1", own=features(0.9, 0.9, 99.0)), indexes)
    assert resolved.tier is Tier.EXACT
    assert resolved.point == FeaturePoint(0.9, 0.9, 99.0, 0.5)


def test_a_row_without_danceability_is_imputed_by_the_profile(rows, indexes):
    vector_index, feature_index = indexes
    resolved = resolve(tagged("Nova Tide", "Title a2"), indexes)
    assert resolved.tier is Tier.EXACT
    assert resolved.point.danceability is None
    # Mean of the dataset's known danceabilities: 0.4, 0.9, 0.1, 0.5, 0.7.
    assert vector_index.default_danceability == pytest.approx(0.52)
    assert resolved.point.vector(vector_index.default_danceability)[3] == pytest.approx(0.52)


# --- artist tier ------------------------------------------------------------------


def test_artist_tier_uses_the_mean_of_the_artists_rows(indexes):
    resolved = resolve(tagged("Nova Tide", "A Song Not In The Dataset"), indexes)
    assert resolved.tier is Tier.ARTIST
    assert resolved.point.energy == pytest.approx(0.4)
    assert resolved.point.valence == pytest.approx(0.4)
    assert resolved.point.tempo == pytest.approx(90.0)
    # a2 has no danceability: it counts as the dataset mean (0.52).
    assert resolved.point.danceability == pytest.approx((0.4 + 0.52) / 2)


def test_artist_match_ignores_case_spacing_and_punctuation(indexes):
    assert resolve(tagged("  NOVA   tide!", "Whatever"), indexes).tier is Tier.ARTIST


@pytest.mark.parametrize(
    "artist",
    [
        "Nova Tide, Someone Else",
        "Nova Tide & Someone",
        "Nova Tide x Someone",
        "Nova Tide feat. Someone",
        "Nova Tide ft. Someone",
        "Nova Tide featuring Someone",
        "Nova Tide (feat. Someone)",
    ],
)
def test_multi_artist_strings_fall_back_to_the_first_artist(artist, indexes):
    resolved = resolve(tagged(artist, "Collab"), indexes)
    assert resolved.tier is Tier.ARTIST
    assert resolved.point.tempo == pytest.approx(90.0)


def test_the_full_artist_string_is_tried_before_the_split(indexes):
    # "Simon & Garfunkel" is an artist of its own in the dataset: it wins over
    # the first artist ("Simon").
    resolved = resolve(tagged("Simon & Garfunkel", "Not A Row"), indexes)
    assert resolved.tier is Tier.ARTIST
    assert resolved.point.tempo == pytest.approx(70.0)
    # Without a full match, the first artist is used.
    resolved = resolve(tagged("Simon & Someone Else", "Not A Row"), indexes)
    assert resolved.point.tempo == pytest.approx(150.0)


def test_only_the_first_artist_is_used_for_the_fallback(indexes):
    assert resolve(tagged("Unknown Act feat. Nova Tide", "Collab"), indexes).tier is Tier.DEFAULT


def test_artist_estimate_needs_a_real_name(indexes):
    vector_index, _ = indexes
    assert artist_estimate("   ", vector_index) is None
    assert artist_estimate("(feat. Nova Tide)", vector_index) is None
    assert artist_estimate("Nobody", vector_index) is None


def test_artist_tier_uses_the_precomputed_index(indexes):
    vector_index, _ = indexes
    assert vector_index.artist_count(artist_key("Nova Tide")) == 2
    assert vector_index.artist_point(artist_key("Nova Tide")) is not None
    assert vector_index.artist_point("nobody") is None


# --- genre tier ----------------------------------------------------------------------


def expected_point(genres, moods=(), danceability=True):
    """Hand-computed features for the given prior keys and mood tags."""
    priors = [h.GENRE_PRIORS[g] for g in genres] or [h.DEFAULT_PRIOR]
    prior = h.GenrePrior(
        sum(p.energy for p in priors) / len(priors),
        sum(p.valence for p in priors) / len(priors),
        sum(p.danceability for p in priors) / len(priors),
        sum(p.tempo for p in priors) / len(priors),
    )
    deltas = [h.mood_deltas(m) for m in moods]
    de = sum(d[0] for d in deltas) / len(deltas) if deltas else 0.0
    dv = sum(d[1] for d in deltas) / len(deltas) if deltas else 0.0
    return FeaturePoint(
        h.clip01(h.base_energy(prior, prior.tempo, mood_delta=de)),
        h.clip01(h.base_valence(prior, prior.tempo, mood_delta=dv)),
        prior.tempo,
        h.clip01(h.base_danceability(prior, prior.tempo)),
    )


def test_genre_tier_from_an_itunes_genre(indexes):
    resolved = resolve(tagged("Nobody", "Song", ["Dance"], Source.ITUNES), indexes)
    assert resolved.tier is Tier.GENRE
    assert resolved.point == expected_point(["electronic"])
    # The typical BPM of the genre, since a Side A track has none.
    assert resolved.point.tempo == h.GENRE_PRIORS["electronic"].tempo


def test_genre_tier_from_audius_genre_and_mood(indexes):
    tags = ["Electronic", "Energizing"]
    resolved = resolve(tagged("Nobody", "Song", tags, Source.AUDIUS), indexes)
    assert resolved.tier is Tier.GENRE
    assert resolved.point == expected_point(["electronic"], ["energizing"])


def test_genre_estimate_with_audius_lofi_and_trap():
    assert genre_estimate(["Lo-Fi"]) == expected_point(["hip-hop", "ambient"])
    assert genre_estimate(["Trap"]) == expected_point(["hip-hop"])


def test_genre_estimate_without_a_tempo_is_unchanged_and_with_one_uses_it():
    typical = genre_estimate(["metal"])
    assert genre_estimate(["metal"], tempo=None) == typical
    assert genre_estimate(["metal"], tempo=typical.tempo) == typical
    slow = genre_estimate(["metal"], tempo=70.0)
    assert slow.tempo == 70.0
    assert slow.energy < typical.energy and slow.valence < typical.valence


def test_mood_delta_is_applied_on_top_of_the_genre():
    plain = genre_estimate(["Electronic"])
    moody = genre_estimate(["Electronic", "Melancholy"])
    energy_delta, valence_delta = h.mood_deltas("melancholy")
    assert moody.energy == pytest.approx(plain.energy + energy_delta)
    assert moody.valence == pytest.approx(plain.valence + valence_delta)
    assert moody.tempo == plain.tempo
    assert moody.danceability == plain.danceability


def test_several_moods_are_averaged():
    both = genre_estimate(["pop", "melancholy", "upbeat"])
    expected = expected_point(["pop"], ["melancholy", "upbeat"])
    assert both == expected


def test_matched_genres_are_averaged_once_each():
    assert genre_estimate(["Pop", "Rock"]) == expected_point(["pop", "rock"])
    # House and Techno are both electronic: the genre counts once.
    assert genre_estimate(["House", "Techno"]) == expected_point(["electronic"])
    assert genre_estimate(["House", "Pop"]) == expected_point(["electronic", "pop"])


def test_only_a_mood_uses_the_neutral_prior():
    assert genre_estimate(["Melancholy"]) == expected_point([], ["melancholy"])
    assert genre_estimate(["Melancholy"]).tempo == h.DEFAULT_PRIOR.tempo


@pytest.mark.parametrize(
    "tags", [[], ["night drive"], ["Podcasts", "80s"], ["other"], [" "]]
)
def test_unmatched_tags_give_no_genre_estimate(tags):
    assert genre_estimate(tags) is None


def test_genre_estimates_are_clipped_and_deterministic():
    for tag in list(h.GENRE_ALIASES) + list(h.GENRE_PRIORS):
        for mood in list(h.MOOD_ENERGY_DELTA):
            point = genre_estimate([tag, mood])
            assert point is not None
            assert 0.0 <= point.energy <= 1.0
            assert 0.0 <= point.valence <= 1.0
            assert 0.0 <= point.danceability <= 1.0
    assert genre_estimate(["rock"]) == genre_estimate(["rock"])


def test_genre_tier_does_not_use_the_network_or_the_dataset():
    assert genre_estimate(["jazz"]) is not None  # no index passed at all


# --- cascade order ----------------------------------------------------------------------


def test_artist_beats_genre(indexes):
    resolved = resolve(tagged("Nova Tide", "Unknown Song", ["Dance"]), indexes)
    assert resolved.tier is Tier.ARTIST


def test_genre_beats_default(indexes):
    assert resolve(tagged("Nobody", "Unknown Song", ["Dance"]), indexes).tier is Tier.GENRE


def test_exact_beats_everything(indexes):
    resolved = resolve(tagged("Nova Tide", "Title a1", ["Dance"]), indexes)
    assert resolved.tier is Tier.EXACT
    assert resolved.point.energy == pytest.approx(0.2)


def test_default_is_the_dataset_centroid(rows, indexes):
    vector_index, _ = indexes
    resolved = resolve(tagged("Nobody", "Unknown Song"), indexes)
    assert resolved.tier is Tier.DEFAULT
    assert resolved.point == vector_index.centroid
    assert resolved.point.energy == pytest.approx(sum(r.energy for r in rows) / len(rows))
    assert resolved.point.valence == pytest.approx(sum(r.valence for r in rows) / len(rows))
    assert resolved.point.tempo == pytest.approx(sum(r.tempo for r in rows) / len(rows))


def test_the_centroid_of_an_empty_index_is_none():
    assert VectorIndex.from_rows([]).centroid is None


def test_a_track_with_nothing_at_all_cannot_be_used(indexes):
    assert resolve(tagged(" ", " "), indexes) is None
    # A blank artist and title with a genre tag still says something.
    assert resolve(tagged(" ", " ", ["Jazz"]), indexes).tier is Tier.GENRE


def test_a_track_with_one_blank_field_still_gets_the_default(indexes):
    assert resolve(tagged("Nobody", " "), indexes).tier is Tier.DEFAULT
    assert resolve(tagged(" ", "Some Title"), indexes).tier is Tier.DEFAULT


# --- weights and the profile -------------------------------------------------------------


def test_weights_are_the_named_constants():
    assert (EXACT_WEIGHT, ARTIST_WEIGHT, GENRE_WEIGHT, DEFAULT_WEIGHT) == (1.0, 0.75, 0.5, 0.25)
    assert est.TIER_WEIGHTS == {
        Tier.EXACT: 1.0,
        Tier.ARTIST: 0.75,
        Tier.GENRE: 0.5,
        Tier.DEFAULT: 0.25,
    }


def point(tier, energy, valence=0.5, tempo=100.0):
    return SideAPoint(FeaturePoint(energy, valence, tempo, 0.5), tier)


def test_profile_is_a_weighted_mean():
    points = [
        point(Tier.EXACT, 0.2, tempo=100.0),
        point(Tier.ARTIST, 0.6, tempo=120.0),
        point(Tier.GENRE, 1.0, tempo=140.0),
    ]
    profile = _side_a_profile(points, 0.5)
    total = 1.0 + 0.75 + 0.5
    assert profile.energy == pytest.approx((0.2 * 1.0 + 0.6 * 0.75 + 1.0 * 0.5) / total)
    assert profile.tempo == pytest.approx((100 * 1.0 + 120 * 0.75 + 140 * 0.5) / total)
    assert profile.vector[0] == pytest.approx(profile.energy)
    assert profile.last_tempo == 140.0


def test_default_tracks_contribute_nothing_when_a_better_tier_exists():
    better = [point(Tier.EXACT, 0.2, tempo=100.0), point(Tier.GENRE, 0.8, tempo=140.0)]
    with_default = [*better, point(Tier.DEFAULT, 0.99, 0.99, 199.0)]
    alone = _side_a_profile(better, 0.5)
    mixed = _side_a_profile(with_default, 0.5)
    assert mixed.as_dict() == alone.as_dict()
    assert list(mixed.vector) == list(alone.vector)
    # The smoothing start does not come from a track that contributes nothing.
    assert mixed.last_tempo == alone.last_tempo == 140.0


def test_all_default_tracks_give_the_centroid():
    centroid = point(Tier.DEFAULT, 0.4, 0.6, 110.0)
    profile = _side_a_profile([centroid, centroid, centroid], 0.5)
    assert profile.as_dict() == pytest.approx({"energy": 0.4, "valence": 0.6, "tempo": 110.0})
    assert profile.last_tempo == 110.0


def test_the_profile_of_no_points_is_none():
    assert _side_a_profile([], 0.5) is None


def test_exact_only_profiles_are_a_plain_mean():
    points = [point(Tier.EXACT, 0.2), point(Tier.EXACT, 0.6)]
    assert _side_a_profile(points, 0.5).energy == pytest.approx(0.4)


# --- the engine ------------------------------------------------------------------------------


def run(side_a, rows, intent=Intent.SAME_VIBE, limit=20):
    return recommend_side_b(
        side_a, intent, VectorIndex.from_rows(rows), FeatureIndex.from_rows(rows), limit=limit
    )


@pytest.mark.parametrize("intent", list(Intent))
def test_all_unmatched_tracks_without_tags_still_get_results(rows, intent):
    side_a = [tagged("Nobody", f"Song {i}", n=str(i)) for i in range(3)]
    result = run(side_a, rows, intent)
    assert result.reason is None
    assert result.profile is not None
    assert result.counts == ProfileCounts(default=3)
    if intent is not Intent.PLOT_TWIST:
        assert result.entries


def test_all_unmatched_profile_is_the_centroid(rows):
    result = run([tagged("Nobody", "Song")], rows)
    n = len(rows)
    assert result.profile == pytest.approx(
        {
            "energy": sum(r.energy for r in rows) / n,
            "valence": sum(r.valence for r in rows) / n,
            "tempo": sum(r.tempo for r in rows) / n,
        }
    )


def test_a_mixed_side_a_counts_every_tier(rows):
    side_a = [
        tagged("Other One", "Title o1", n="1"),  # exact (dataset)
        tagged("Nobody", "Own", own=features(0.5, 0.5, 100.0), n="2"),  # exact (own)
        tagged("Nova Tide", "New Song", n="3"),  # artist
        tagged("Simon x Friend", "New Song", n="4"),  # artist (first artist)
        tagged("Nobody", "Jazzy", ["Jazz"], Source.ITUNES, n="5"),  # genre
        tagged("Nobody", "Moody", ["Peaceful"], Source.AUDIUS, n="6"),  # genre (mood)
        tagged("Nobody", "Blank", n="7"),  # default
    ]
    result = run(side_a, rows)
    assert result.reason is None
    assert result.counts == ProfileCounts(exact=2, artist=2, genre=2, default=1)
    assert result.counts.estimated == 5
    assert result.counts.total == len(side_a)
    # The last Side A track is `default`, so the smoothing start is the last
    # track that contributes: the mood-only estimate at the neutral tempo.
    assert result.last_tempo == h.DEFAULT_PRIOR.tempo


def test_last_tempo_can_be_an_estimate(rows):
    side_a = [
        tagged("Nobody", "Own", own=features(0.5, 0.5, 100.0), n="1"),
        tagged("Nobody", "Dance Song", ["Dance"], Source.ITUNES, n="2"),
    ]
    assert run(side_a, rows).last_tempo == h.GENRE_PRIORS["electronic"].tempo


def test_estimated_tracks_are_still_excluded_from_side_b(rows):
    side_a = [tagged("Other One", "Title o1")]
    result = run(side_a, rows, limit=40)
    assert "o1" not in [e.row.dataset_id for e in result.entries]


@pytest.mark.parametrize("smooth", [True, False])
def test_counts_are_reported_with_and_without_smoothing(rows, smooth):
    side_a = [tagged("Nova Tide", "New"), tagged("Nobody", "Other")]
    vector_index, feature_index = VectorIndex.from_rows(rows), FeatureIndex.from_rows(rows)
    result = recommend_side_b(
        side_a, Intent.SAME_VIBE, vector_index, feature_index, smooth=smooth
    )
    assert result.counts == ProfileCounts(artist=1, default=1)


def test_counts_are_reported_with_limit_zero(rows):
    result = run([tagged("Nova Tide", "New")], rows, limit=0)
    assert result.reason is None
    assert result.entries == []
    assert result.counts == ProfileCounts(artist=1)


def test_insufficient_audio_features_only_when_nothing_is_usable(rows):
    result = run([tagged(" ", " "), tagged("  ", "\t", n="2")], rows)
    assert result.reason == "insufficient_audio_features"
    assert result.entries == []
    assert result.counts == ProfileCounts(ignored=2)
    assert run([], rows).reason == "insufficient_audio_features"


def test_one_usable_track_is_enough_and_the_blank_one_is_ignored(rows):
    result = run([tagged(" ", " "), tagged("Nobody", "Song", n="2")], rows)
    assert result.reason is None
    assert result.counts == ProfileCounts(default=1, ignored=1)


def test_no_dataset_runs_the_cascade_without_the_dataset_tiers(rows):
    side_a = [
        tagged("Nobody", "Own", own=features(), n="1"),
        tagged("Other One", "Title o1", n="2"),  # in the dataset, but there is none here
        tagged("Nobody", "Genre", ["Dance"], n="3"),  # tags still give the genre tier
    ]
    for vector_index in (None, VectorIndex.from_rows([])):
        result = recommend_side_b(
            side_a, Intent.SAME_VIBE, vector_index, FeatureIndex.from_rows(rows)
        )
        assert result.reason is None
        assert result.entries == []
        assert result.profile is not None
        assert result.counts == ProfileCounts(exact=1, genre=1, default=1)
        assert result.genre_profile.weights == {"electronic": 1.0}


def test_static_prior_is_the_mean_of_the_genre_priors():
    from app.dataset.heuristics import GENRE_PRIORS
    from app.recommender.estimate import STATIC_PRIOR

    priors = list(GENRE_PRIORS.values())
    count = len(priors)
    assert STATIC_PRIOR.energy == pytest.approx(sum(p.energy for p in priors) / count)
    assert STATIC_PRIOR.valence == pytest.approx(sum(p.valence for p in priors) / count)
    assert STATIC_PRIOR.tempo == pytest.approx(sum(p.tempo for p in priors) / count)
    assert STATIC_PRIOR.danceability == pytest.approx(
        sum(p.danceability for p in priors) / count
    )
    # The documented values (14 genres).
    assert count == 14
    assert round(STATIC_PRIOR.energy, 4) == 0.5507
    assert round(STATIC_PRIOR.valence, 4) == 0.505
    assert round(STATIC_PRIOR.danceability, 4) == 0.5464
    assert round(STATIC_PRIOR.tempo, 2) == 108.14


def test_default_tier_without_a_dataset_is_the_static_prior():
    from app.recommender.estimate import STATIC_PRIOR, resolve_side_a_track
    from app.recommender.index import VectorIndex as Index

    resolved = resolve_side_a_track(tagged("Nobody", "Song"), None, Index([], 0.5))
    assert resolved is not None
    assert resolved.tier.value == "default"
    assert resolved.point == STATIC_PRIOR


@pytest.mark.parametrize("has_dataset", [True, False])
@pytest.mark.parametrize("size", [0, 1, 2, 5, 9])
def test_counts_add_up_on_every_path(rows, size, has_dataset):
    pool = [
        tagged("Other One", "Title o1", n="1"),
        tagged("Nobody", "Own", own=features(), n="2"),
        tagged("Nova Tide", "New", n="3"),
        tagged("Nobody", "Genre", ["Dance"], n="4"),
        tagged("Nobody", "Default", n="5"),
        tagged(" ", " ", n="6"),
        tagged("Nobody", "Genre2", ["Hip-Hop/Rap", "Fiery"], n="7"),
        tagged("Simon feat. X", "Collab", n="8"),
        tagged("Nobody", "Default2", n="9"),
    ]
    side_a = pool[:size]
    vector_index = VectorIndex.from_rows(rows) if has_dataset else None
    for intent in Intent:
        result = recommend_side_b(
            side_a, intent, vector_index, FeatureIndex.from_rows(rows), smooth=False
        )
        counts = result.counts
        assert counts.exact + counts.estimated + counts.ignored == size
        assert counts.artist + counts.genre + counts.default == counts.estimated


# --- the service and the endpoint response ----------------------------------------------------


async def test_service_serves_deezer_style_tracks_with_no_tags_and_no_match():
    rows = [drow(f"r{i}", tempo=100.0 + 10 * i, energy=0.3 + 0.1 * i) for i in range(1, 6)]
    side_a = [tagged("Nobody", f"Unknown {i}", n=str(i)) for i in range(3)]
    response = await run_service(
        side_a,
        "SAME_VIBE",
        1800,
        [CatalogAdapter(small_catalog(rows))],
        VectorIndex.from_rows(rows),
        FeatureIndex.from_rows(rows),
    )
    assert response.reason is None
    assert response.side_b_tracks
    match = response.profile_match
    assert (match.exact, match.estimated, match.ignored) == (0, 3, 0)
    assert match.estimated_by.default == 3
    assert (match.estimated_by.artist, match.estimated_by.genre) == (0, 0)


async def test_service_reports_the_tiers_of_a_mixed_side_a():
    rows = [drow(f"r{i}", tempo=100.0 + 10 * i) for i in range(1, 6)]
    side_a = [
        tagged("Nobody", "Own", own=features(), n="1"),
        tagged("Artist r1", "New Song", n="2"),
        tagged("Nobody", "Dance Song", ["Dance"], Source.ITUNES, n="3"),
        tagged("Nobody", "Mystery", n="4"),
    ]
    response = await run_service(
        side_a,
        "SAME_VIBE",
        1800,
        [CatalogAdapter(small_catalog(rows))],
        VectorIndex.from_rows(rows),
        FeatureIndex.from_rows(rows),
    )
    assert response.reason is None
    match = response.profile_match.model_dump()
    assert match == {
        "exact": 1,
        "estimated": 3,
        "ignored": 0,
        "estimated_by": {"artist": 1, "genre": 1, "default": 1},
    }


async def test_service_with_nothing_usable_returns_insufficient_audio_features():
    rows = [drow("r1")]
    response = await run_service(
        [tagged(" ", " ")],
        "SAME_VIBE",
        1800,
        [CatalogAdapter({})],
        VectorIndex.from_rows(rows),
        FeatureIndex.from_rows(rows),
    )
    assert response.reason == "insufficient_audio_features"
    assert response.side_b_tracks == []
    assert response.profile_match.model_dump() == {
        "exact": 0,
        "estimated": 0,
        "ignored": 1,
        "estimated_by": {"artist": 0, "genre": 0, "default": 0},
    }


async def test_service_log_line_has_the_tiers_and_no_titles(caplog):
    caplog.set_level(logging.DEBUG)
    rows = [drow(f"r{i}") for i in range(1, 4)]
    side_a = [
        tagged("Secret Artist", "Secret Title", ["Dance"], n="1"),
        tagged("Hidden Band", "Hidden Song", n="2"),
    ]
    await run_service(
        side_a,
        "SAME_VIBE",
        1800,
        [CatalogAdapter(small_catalog(rows))],
        VectorIndex.from_rows(rows),
        FeatureIndex.from_rows(rows),
    )
    lines = [
        r.getMessage()
        for r in caplog.records
        if r.getMessage().startswith("side b: intent=")
    ]
    assert lines == [
        "side b: intent=SAME_VIBE side_a=2 exact=0 estimated=2 "
        "(artist=0 genre=1 default=1) ignored=0 reason=none fitted=3 "
        "genres=electronic:1.00 same=0 related=0 other=3 quota=none "
        "live=disabled pool=0 live_fitted=0 catalog_fitted=3 fallback=live_disabled "
        "cache_hits=0 live_requests=0 catalog=available "
        "languages=any lang_in=0 lang_unknown=3 lang_out=0"
    ]
    for fragment in ("Secret", "Hidden", "Dance", "http", "cdn.example.com"):
        assert fragment not in caplog.text
