import pytest
from helpers import FIXTURES
from test_engine import drow, features, run, track

from app.dataset import load_dataset
from app.recommender import engine as engine_module
from app.recommender.engine import Intent, SideBCandidate
from app.recommender.explain import explain
from app.recommender.smoothing import smooth_bpm, tempo_gap

SAMPLE = FIXTURES / "dataset_sample.csv"


def cand(dataset_id: str, tempo: float, score: float = 0.5) -> SideBCandidate:
    return SideBCandidate(row=drow(dataset_id, tempo=tempo), score=score)


def order(candidates) -> list[str]:
    return [c.row.dataset_id for c in candidates]


# --- tempo gap ------------------------------------------------------------


@pytest.mark.parametrize(
    "a,b,expected",
    [
        (120, 124, 4),
        (100, 100, 0),
        (60, 120, 0),  # double
        (128, 64, 0),  # half
        (62, 124, 0),
        (60, 125, 5),  # near double
        (90, 120, 30),
    ],
)
def test_tempo_gap_treats_half_and_double_as_equivalent(a, b, expected):
    assert tempo_gap(a, b) == pytest.approx(expected)
    assert tempo_gap(b, a) == pytest.approx(expected)


# --- smoothing ------------------------------------------------------------


def test_smooth_bpm_orders_greedily_by_nearest_tempo():
    candidates = [cand("a", 140), cand("b", 122), cand("c", 118), cand("d", 100)]
    # 120 -> 122 (2) -> 118 (4) -> 100 (18) -> 140 (40)
    assert order(smooth_bpm(candidates, 120)) == ["b", "c", "d", "a"]


def test_smooth_bpm_handles_half_and_double_tempo():
    candidates = [cand("far", 100), cand("near", 130), cand("half", 62)]
    # 62 is a half-time 124, so it is 4 BPM from 120 and beats 130 (10).
    # From 62, 130 counts as 6 away from double time and beats 100 (24).
    assert order(smooth_bpm(candidates, 120)) == ["half", "near", "far"]
    # Without the equivalence the order would start with 130.
    assert tempo_gap(120, 62) < abs(120 - 130)


def test_smooth_bpm_starts_from_the_given_tempo():
    candidates = [cand("slow", 80), cand("fast", 160)]
    assert order(smooth_bpm(candidates, 150)) == ["fast", "slow"]
    assert order(smooth_bpm(candidates, 90)) == ["slow", "fast"]


def test_smooth_bpm_breaks_ties_by_score_then_dataset_id():
    candidates = [
        cand("c", 124, score=0.4),
        cand("b", 116, score=0.4),
        cand("a", 124, score=0.6),
    ]
    # 124 and 116 are both 4 from 120. Equal scores fall back to the id.
    assert order(smooth_bpm(candidates, 120)) == ["b", "c", "a"]
    better = [cand("x", 124, score=0.3), cand("y", 116, score=0.2)]
    assert order(smooth_bpm(better, 120)) == ["y", "x"]


def test_smooth_bpm_returns_the_same_candidates_without_mutating_the_input():
    candidates = [cand(str(i), t) for i, t in enumerate([150, 90, 120, 100])]
    snapshot = list(candidates)
    result = smooth_bpm(candidates, 110)
    assert candidates == snapshot
    assert sorted(order(result)) == sorted(order(candidates))
    assert all(any(r is c for c in candidates) for r in result)


def test_smooth_bpm_with_no_candidates():
    assert smooth_bpm([], 120) == []


# --- smoothing inside the engine -------------------------------------------


def test_smoothing_does_not_change_which_candidates_are_selected(monkeypatch):
    rows = load_dataset(SAMPLE)
    side_a = [track("Velvet Comet", "Glass Hours"), track("Midnight Arcade", "Coin Slot")]
    for intent in Intent:
        smoothed = run(side_a, intent, rows, limit=10)
        monkeypatch.setattr(engine_module, "smooth_bpm", lambda c, start: list(c))
        raw = run(side_a, intent, rows, limit=10)
        monkeypatch.undo()
        assert {e.row.dataset_id for e in smoothed.entries} == {e.row.dataset_id for e in raw.entries}


def test_engine_starts_smoothing_from_the_last_side_a_track_not_the_mean():
    # Side A tempos 80 then 180 (mean 130): the first Side B track follows 180.
    side_a = [
        track("One", "Slow", features(tempo=80.0)),
        track("Two", "Fast", features(tempo=180.0)),
    ]
    rows = [drow("mid", tempo=130.0), drow("high", tempo=175.0)]
    assert [e.row.dataset_id for e in run(side_a, Intent.SAME_VIBE, rows).entries] == ["high", "mid"]


def test_engine_start_ignores_a_last_track_without_features():
    side_a = [
        track("One", "Fast", features(tempo=180.0)),
        track("Nobody", "Nothing"),
    ]
    rows = [drow("mid", tempo=130.0), drow("high", tempo=175.0)]
    assert [e.row.dataset_id for e in run(side_a, Intent.SAME_VIBE, rows).entries] == ["high", "mid"]


# --- explainability -------------------------------------------------------

PROFILE = {"energy": 0.70, "valence": 0.45, "tempo": 120.0}


def test_same_vibe_note():
    row = drow("a", energy=0.72, valence=0.41, tempo=122.0)
    assert explain(Intent.SAME_VIBE, row, PROFILE) == (
        "Same Vibe: energy 0.72 and valence 0.41 match your Side A (0.70 / 0.45) at 122 BPM."
    )


def test_deep_cut_note_with_and_without_popularity():
    assert explain(Intent.DEEP_CUT_DISCOVERY, drow("a", popularity=18), PROFILE) == (
        "Deep Cut: similar mood to your Side A from an artist not on it (popularity 18)."
    )
    assert explain(Intent.DEEP_CUT_DISCOVERY, drow("a"), PROFILE) == (
        "Deep Cut: similar mood to your Side A from an artist not on it."
    )
    assert "popularity 0" in explain(Intent.DEEP_CUT_DISCOVERY, drow("a", popularity=0), PROFILE)


def test_deep_cut_note_never_claims_the_artist_is_lesser_known():
    # A popularity-100 track can still be picked: the note must not oversell it.
    rows = [
        drow("close_hit", energy=0.5, popularity=100),
        drow("farther_gem", energy=0.55, popularity=0),
    ]
    result = run([track("Side", "A", features())], Intent.DEEP_CUT_DISCOVERY, rows)
    notes = {e.row.dataset_id: e.explainability_note for e in result.entries}
    assert "(popularity 100)" in notes["close_hit"]
    assert "(popularity 0)" in notes["farther_gem"]
    assert not any("lesser-known" in note for note in notes.values())


def test_deep_cut_notes_mention_popularity_only_when_the_row_has_it():
    rows = [
        drow("with", "Artist With", popularity=42),
        drow("without", "Artist Without"),
        drow("zero", "Artist Zero", popularity=0),
    ]
    result = run([track("Side", "A", features())], Intent.DEEP_CUT_DISCOVERY, rows)
    notes = {e.row.dataset_id: e.explainability_note for e in result.entries}
    assert set(notes) == {"with", "without", "zero"}
    assert "(popularity 42)" in notes["with"]
    assert "(popularity 0)" in notes["zero"]
    assert "popularity" not in notes["without"]
    assert not any("lesser-known" in note for note in notes.values())


def test_plot_twist_note():
    row = drow("a", energy=0.68, valence=0.30)
    profile = {"energy": 0.66, "valence": 0.75, "tempo": 120.0}
    assert explain(Intent.PLOT_TWIST, row, profile) == (
        "Plot Twist: keeps the energy (0.68) but flips the mood from valence 0.75 to 0.30."
    )


@pytest.mark.parametrize(
    "previous,current,suffix",
    [
        (120, 124, " Smooth transition from 120 to 124 BPM."),
        (120, 128, " Smooth transition from 120 to 128 BPM."),  # exactly 8
        (120, 128.5, ""),  # over 8
        (120, 100, ""),
        (62, 124, " Smooth transition from 62 to 124 BPM."),  # half/double
        (60, 130, ""),  # 130 vs double time (120) is 10
    ],
)
def test_transition_suffix(previous, current, suffix):
    row = drow("a", tempo=current)
    base = explain(Intent.SAME_VIBE, row, PROFILE)
    assert explain(Intent.SAME_VIBE, row, PROFILE, previous_tempo=previous) == base + suffix


def test_transition_suffix_applies_to_every_intent():
    row = drow("a", tempo=124.0, popularity=5)
    for intent in Intent:
        assert explain(intent, row, PROFILE, previous_tempo=120.0).endswith(
            " Smooth transition from 120 to 124 BPM."
        )
        assert "Smooth" not in explain(intent, row, PROFILE)


def test_engine_adds_the_suffix_from_the_second_entry_on():
    rows = [drow("a", tempo=122.0), drow("b", tempo=126.0), drow("c", tempo=200.0)]
    side_a = [track("Side", "A", features(tempo=120.0))]
    entries = run(side_a, Intent.SAME_VIBE, rows).entries
    assert [e.row.dataset_id for e in entries] == ["a", "b", "c"]
    assert "Smooth" not in entries[0].explainability_note
    assert entries[1].explainability_note.endswith(" Smooth transition from 122 to 126 BPM.")
    assert "Smooth" not in entries[2].explainability_note


@pytest.mark.parametrize("intent", list(Intent))
def test_every_engine_entry_has_a_clean_note(intent):
    rows = load_dataset(SAMPLE)
    side_a = [track("Velvet Comet", "Glass Hours"), track("Midnight Arcade", "Coin Slot")]
    # Plot Twist has only 10 rows far enough in valence from this Side A.
    result = run(side_a, intent, rows, limit=10)
    assert len(result.entries) == 10
    for entry in result.entries:
        note = entry.explainability_note
        assert note.startswith({
            Intent.SAME_VIBE: "Same Vibe: ",
            Intent.DEEP_CUT_DISCOVERY: "Deep Cut: ",
            Intent.PLOT_TWIST: "Plot Twist: ",
        }[intent])
        assert "http" not in note
        assert not any(name in note for name in ("SoundCloud", "Spotify", "Deezer", "iTunes", "Jamendo", "Audius", "Dataset", "via "))
    assert any("Smooth transition" in e.explainability_note for e in result.entries)


def test_notes_are_deterministic():
    rows = load_dataset(SAMPLE)
    side_a = [track("Velvet Comet", "Glass Hours")]
    first = run(side_a, Intent.SAME_VIBE, rows, limit=10)
    second = run(side_a, Intent.SAME_VIBE, list(reversed(rows)), limit=10)
    assert [e.explainability_note for e in first.entries] == [
        e.explainability_note for e in second.entries
    ]
