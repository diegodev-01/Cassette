"""Notes of live and catalog picks."""

import pytest
from test_engine import drow

from app.recommender.explain import CATALOG_SUFFIX, explain, explain_catalog, explain_live
from app.recommender.models import Context, Intent, LiveInfo

SAME = Intent.SAME_VIBE
DEEP = Intent.DEEP_CUT_DISCOVERY
TWIST = Intent.PLOT_TWIST
ROW = drow("x", tempo=130.0)


def note(info, previous=None, estimated=False):
    return explain_live(info, ROW, previous, estimated)


# --- Same Vibe ---------------------------------------------------------------------


def test_same_vibe_related_artist_note_matches_the_documented_example():
    info = LiveInfo(SAME, Context.RELATED, artist="Slipknot", genre="metal", tier="genre")
    assert note(info) == "Same Vibe: metal from an artist related to Slipknot — mood estimated from genre."


def test_same_vibe_related_without_a_genre():
    info = LiveInfo(SAME, Context.RELATED, artist="Slipknot", tier="default")
    assert note(info) == "Same Vibe: from an artist related to Slipknot — mood estimated."


def test_same_vibe_own_track_and_genre_pick():
    own = LiveInfo(SAME, Context.OWN, artist="Slipknot", genre="metal", tier="artist")
    assert note(own) == "Same Vibe: more from Slipknot — mood estimated from the artist."
    genre = LiveInfo(SAME, Context.GENRE, genre="pop", tier="genre")
    assert note(genre) == "Same Vibe: pop like your Side A — mood estimated from genre."
    bare = LiveInfo(SAME, Context.GENRE, tier="exact")
    assert note(bare) == "Same Vibe: like your Side A — mood from known features."


@pytest.mark.parametrize(
    "tier,text",
    [
        ("exact", "mood from known features"),
        ("artist", "mood estimated from the artist"),
        ("genre", "mood estimated from genre"),
        ("default", "mood estimated"),
    ],
)
def test_the_mood_clause_follows_the_cascade_tier(tier, text):
    info = LiveInfo(SAME, Context.GENRE, genre="metal", tier=tier)
    assert note(info).endswith(f"— {text}.")


# --- Deep Cut -----------------------------------------------------------------------


def test_deep_cut_related_note_matches_the_documented_example():
    info = LiveInfo(DEEP, Context.RELATED, artist="Slipknot", genre="metal", lesser_heard=True)
    assert note(info) == "Deep Cut: a lesser-heard metal track from an artist related to Slipknot."


def test_deep_cut_says_lesser_heard_only_when_flagged():
    flagged = LiveInfo(DEEP, Context.RELATED, artist="Slipknot", genre="metal", lesser_heard=True)
    plain = LiveInfo(DEEP, Context.RELATED, artist="Slipknot", genre="metal")
    assert "lesser-heard" in note(flagged)
    assert note(plain) == "Deep Cut: a metal track from an artist related to Slipknot."


def test_deep_cut_genre_pick_and_missing_genre():
    info = LiveInfo(DEEP, Context.GENRE, genre="metal", lesser_heard=True)
    assert note(info) == "Deep Cut: a lesser-heard metal track from an artist not on your Side A."
    assert note(LiveInfo(DEEP, Context.GENRE)) == "Deep Cut: a track from an artist not on your Side A."


# --- Plot Twist ----------------------------------------------------------------------


def test_plot_twist_note_matches_the_documented_example():
    info = LiveInfo(TWIST, Context.CONTRAST, genre="latin", side_a_genre="metal", tier="genre")
    assert note(info) == (
        "Plot Twist: jumps from metal to latin — keeps the energy but flips the mood (estimated)."
    )


def test_plot_twist_variants():
    same = LiveInfo(TWIST, Context.CONTRAST, genre="metal", side_a_genre="metal", tier="artist")
    assert note(same) == "Plot Twist: stays in metal but flips the mood (estimated)."
    bare = LiveInfo(TWIST, Context.CONTRAST, tier="default")
    assert note(bare) == "Plot Twist: keeps the energy but flips the mood (estimated)."


def test_plot_twist_does_not_say_estimated_for_an_exact_mood():
    info = LiveInfo(TWIST, Context.CONTRAST, genre="latin", side_a_genre="metal", tier="exact")
    assert note(info).endswith("flips the mood.")
    assert "estimated" not in note(info)


# --- transition suffix, and what a note never says ------------------------------------------


def test_the_transition_suffix_is_added_for_a_smooth_step():
    info = LiveInfo(SAME, Context.GENRE, genre="metal", tier="genre")
    assert note(info, previous=126.0).endswith(" Smooth transition from 126 to 130 BPM.")


def test_the_transition_is_estimated_when_either_tempo_is():
    info = LiveInfo(SAME, Context.GENRE, genre="metal", tier="genre")
    assert note(info, previous=126.0, estimated=True).endswith(
        " Smooth transition from 126 to 130 BPM (estimated)."
    )


def test_no_suffix_without_a_previous_track_or_after_a_big_jump():
    info = LiveInfo(SAME, Context.GENRE, genre="metal", tier="genre")
    assert "Smooth" not in note(info)
    assert "Smooth" not in note(info, previous=100.0)


@pytest.mark.parametrize("intent", list(Intent))
def test_live_notes_have_no_prefix_source_names_or_urls(intent):
    infos = [
        LiveInfo(intent, ctx, artist="Slipknot", genre="metal", side_a_genre="pop", lesser_heard=True)
        for ctx in Context
    ]
    for info in infos:
        text = note(info, previous=128.0, estimated=True).lower()
        assert not text.startswith("fresh pick")
        assert "http" not in text
        for word in ("deezer", "audius", "itunes", "soundcloud", "jamendo"):
            assert word not in text


# --- catalog notes ---------------------------------------------------------------------------


def test_catalog_notes_are_the_existing_note_plus_the_suffix():
    profile = {"energy": 0.5, "valence": 0.5, "tempo": 130.0}
    for intent in Intent:
        plain = explain(intent, ROW, profile, 126.0, None, True)
        assert explain_catalog(intent, ROW, profile, 126.0, None, True) == plain + CATALOG_SUFFIX
    assert CATALOG_SUFFIX == " (from our mood catalog)"
