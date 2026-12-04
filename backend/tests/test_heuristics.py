"""Tests for `app/dataset/heuristics.py` (shared by the builder and Side B)."""

import pytest

from app.dataset import heuristics as h


def test_every_alias_maps_to_known_priors_and_is_normalized():
    for tag, keys in h.GENRE_ALIASES.items():
        assert tag == h.normalize_tag(tag), tag
        assert keys, tag
        assert all(key in h.GENRE_PRIORS for key in keys), tag
        assert len(set(keys)) == len(keys), tag


def test_aliases_do_not_shadow_prior_keys():
    # A tag that is already a prior key resolves to itself, so an alias for it
    # would be dead data.
    assert not set(h.GENRE_ALIASES) & set(h.GENRE_PRIORS)


@pytest.mark.parametrize(
    ("tag", "expected"),
    [
        # iTunes primaryGenreName
        ("Pop", ("pop",)),
        ("Dance", ("electronic",)),
        ("Alternative", ("alternative",)),
        ("Hip-Hop/Rap", ("hip-hop",)),
        ("R&B/Soul", ("r&b",)),
        ("Singer/Songwriter", ("folk", "acoustic")),
        ("Latino", ("latin",)),
        ("Música Mexicana", ("latin",)),
        ("K-Pop", ("pop",)),
        ("Soundtrack", ("classical", "pop")),
        ("  Hard   Rock ", ("rock",)),
        # Audius genre
        ("Electronic", ("electronic",)),
        ("Lo-Fi", ("hip-hop", "ambient")),
        ("Techno", ("electronic",)),
        ("House", ("electronic",)),
        ("Trap", ("hip-hop",)),
        ("Drum & Bass", ("electronic",)),
        # prior keys map to themselves
        ("jazz", ("jazz",)),
        ("hip-hop", ("hip-hop",)),
    ],
)
def test_genres_for_tag(tag, expected):
    assert h.genres_for_tag(tag) == expected


@pytest.mark.parametrize("tag", ["", "   ", "night drive", "Podcasts", "80s", "fiery"])
def test_unknown_tags_map_to_nothing(tag):
    assert h.genres_for_tag(tag) == ()


def test_moods_are_not_genre_aliases():
    for mood in h.MOOD_ENERGY_DELTA:
        assert h.genres_for_tag(mood) == (), mood


def test_mood_deltas_and_known_moods():
    assert h.mood_deltas("Melancholy") == (-0.10, -0.20)
    assert h.mood_deltas(None) == (0.0, 0.0)
    assert h.mood_deltas("nonsense") == (0.0, 0.0)
    assert h.is_known_mood(" Energizing ")
    assert not h.is_known_mood("other")
    assert not h.is_known_mood("synthwave")
    assert not h.is_known_mood(None)


def test_base_functions_have_no_jitter_and_match_the_formulas():
    prior = h.GENRE_PRIORS["pop"]
    tempo = 118.0
    assert h.base_energy(prior, tempo) == pytest.approx(
        (0.5 * 0.70 + 0.2 * h.tempo_term(tempo)) / 0.7
    )
    assert h.base_valence(prior, tempo, mood_delta=0.1, mode_delta=-0.06) == pytest.approx(
        (0.8 * 0.62 + 0.2 * h.tempo_term(tempo)) + 0.1 - 0.06
    )
    # Same inputs always give the same value, with no track id involved.
    assert h.base_danceability(prior, tempo) == h.base_danceability(prior, tempo)


def test_estimate_is_the_base_value_plus_a_bounded_jitter():
    prior = h.GENRE_PRIORS["jazz"]
    base = h.base_energy(prior, 100.0, mood_delta=h.mood_deltas("peaceful")[0])
    estimated = h.estimate_energy("dz1", "jazz", 100.0, mood="peaceful")
    assert abs(estimated - base) <= h.JITTER_MAX + 0.0005


def test_as_float_rejects_bools_strings_and_non_finite():
    assert h.as_float(3) == 3.0
    assert h.as_float(True) is None
    assert h.as_float("3") is None
    assert h.as_float(float("nan")) is None
    assert h.as_float(float("inf")) is None


# --- canonical_genres ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("tags", "expected"),
    [
        # iTunes primaryGenreName (a single tag)
        (["Hip-Hop/Rap"], {"hip-hop"}),
        (["Alternative"], {"alternative"}),
        (["R&B/Soul"], {"r&b"}),
        (["Singer/Songwriter"], {"folk", "acoustic"}),
        (["Dance"], {"electronic"}),
        (["Children's Music"], set()),
        # Audius genre plus mood: the mood adds nothing
        (["Metal", "Gritty"], {"metal"}),
        (["Electronic", "Energizing"], {"electronic"}),
        (["Soundtrack", "Other"], {"classical", "pop"}),
        (["Lo-Fi"], {"hip-hop", "ambient"}),
        # Deezer chart labels written by the dataset builder (already prior keys)
        (["pop"], {"pop"}),
        (["rock"], {"rock"}),
        (["hip-hop"], {"hip-hop"}),
        (["r&b"], {"r&b"}),
        (["latin"], {"latin"}),
        (["metal"], {"metal"}),
        # several tags, duplicates collapse
        (["Rock", "hard rock", "Pop"], {"rock", "pop"}),
        # unknown, mood-only and empty
        (["Podcasts", "80s"], set()),
        (["fiery", "melancholy"], set()),
        ([], set()),
    ],
)
def test_canonical_genres(tags, expected):
    assert h.canonical_genres(tags) == expected


def test_canonical_genres_are_always_prior_keys():
    every_tag = [*h.GENRE_ALIASES, *h.GENRE_PRIORS, *h.MOOD_ENERGY_DELTA]
    assert h.canonical_genres(every_tag) <= set(h.GENRE_PRIORS)
