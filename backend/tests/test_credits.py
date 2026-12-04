"""Credited artists and the strict Deep Cut exclusion on the dataset path."""

import pytest
from test_engine import drow, features, track

from app.recommender import VectorIndex
from app.recommender.credits import credited_artists, first_artist
from app.recommender.engine import Intent, recommend_side_b
from app.recommender.index import credit_keys, side_a_credit_keys
from app.dataset import FeatureIndex


@pytest.mark.parametrize(
    "artist,expected",
    [
        ("Slipknot", ["Slipknot"]),
        ("Drake feat. Rihanna", ["Drake", "Rihanna"]),
        ("Drake ft. Rihanna", ["Drake", "Rihanna"]),
        ("Drake featuring Rihanna", ["Drake", "Rihanna"]),
        ("Dua Lipa & Elton John", ["Dua Lipa", "Elton John"]),
        ("Mark Ronson, Bruno Mars", ["Mark Ronson", "Bruno Mars"]),
        ("Silk Sonic x Anderson", ["Silk Sonic", "Anderson"]),
        ("Calvin Harris (feat. Rihanna)", ["Calvin Harris", "Rihanna"]),
        ("A, B & C feat. D", ["A", "B", "C", "D"]),
        ("", []),
        (" , & ", []),
    ],
)
def test_credited_artists(artist, expected):
    assert credited_artists(artist) == expected


def test_a_name_that_contains_a_separator_word_is_not_split():
    assert credited_artists("Maxwell") == ["Maxwell"]
    assert credited_artists("The Fox") == ["The Fox"]
    assert credited_artists("Taxi Driver") == ["Taxi Driver"]


def test_first_artist_is_the_first_credit():
    assert first_artist("Drake feat. Rihanna") == "Drake"
    assert first_artist("") == ""


def test_credit_keys_include_the_full_credit_and_every_credited_artist():
    keys = credit_keys("Drake feat. Rihanna")
    assert {"drake", "rihanna"} <= keys
    assert len(keys) == 3
    assert credit_keys("SLIPKNOT") == credit_keys("slipknot") == credit_keys(" Slip-knot ")


def test_side_a_credit_keys_are_the_union():
    keys = side_a_credit_keys(["Dua Lipa & Elton John", "Slipknot"])
    assert {"dualipa", "eltonjohn", "slipknot"} <= keys


def test_the_index_exposes_credit_keys_per_row():
    index = VectorIndex.from_rows([drow("r1", artist="Someone feat. Slipknot")])
    assert {"someone", "slipknot"} <= index.credit_keys_at(0)


def deep_cut(side_a, rows):
    result = recommend_side_b(
        side_a,
        Intent.DEEP_CUT_DISCOVERY,
        VectorIndex.from_rows(rows),
        FeatureIndex.from_rows(rows),
        limit=20,
    )
    return [e.row.dataset_id for e in result.entries]


@pytest.mark.parametrize(
    "credit",
    [
        "Someone feat. Slipknot",
        "Someone ft. Slipknot",
        "Someone featuring Slipknot",
        "Slipknot & Someone",
        "Someone, Slipknot",
        "Someone x Slipknot",
    ],
)
def test_deep_cut_excludes_a_row_with_a_side_a_artist_in_its_credit(credit):
    rows = [drow("c1", artist=credit), drow("ok", artist="Other Band")]
    side_a = [track("Slipknot", "Psychosocial", features())]
    assert deep_cut(side_a, rows) == ["ok"]


def test_deep_cut_excludes_every_credit_of_a_multi_artist_side_a_track():
    rows = [drow("elton", artist="Elton John"), drow("lipa", artist="Dua Lipa"), drow("ok")]
    side_a = [track("Dua Lipa & Elton John", "Cold Heart", features())]
    assert deep_cut(side_a, rows) == ["ok"]


def test_same_vibe_and_plot_twist_still_allow_collaborations():
    rows = [drow("c1", artist="Someone feat. Slipknot", valence=0.9)]
    side_a = [track("Slipknot", "Psychosocial", features(valence=0.2))]
    for intent in (Intent.SAME_VIBE, Intent.PLOT_TWIST):
        result = recommend_side_b(
            side_a, intent, VectorIndex.from_rows(rows), FeatureIndex.from_rows(rows)
        )
        assert [e.row.dataset_id for e in result.entries] == ["c1"]
