"""Genre wording of the Side B notes (see design.md "Side B Engine > Explainability")."""

import re

import pytest
from test_genres import drow, feats, metal_side_a, run, track
from test_recommend_side_b import CatalogAdapter, catalog_for, run_service

from app.dataset import FeatureIndex
from app.dataset.heuristics import canonical_genres
from app.recommender import VectorIndex
from app.recommender.explain import explain
from app.recommender.genres import GENRE_RELATIONS, Bucket, GenreMatch
from app.recommender.models import Intent
from app.recommender.smoothing import SMOOTH_TRANSITION_BPM, tempo_gap

PROFILE = {"energy": 0.88, "valence": 0.28, "tempo": 140.0}
SAME = GenreMatch(Bucket.SAME, "metal", "metal", 0.6)
RELATED = GenreMatch(Bucket.RELATED, "rock", "metal", 0.3)
OTHER = GenreMatch(Bucket.OTHER, None, "metal", 0.0)


def row(**overrides):
    return drow("a", [], **{"energy": 0.90, "valence": 0.30, "tempo": 140.0, **overrides})


# --- Same Vibe ----------------------------------------------------------------------------


def test_same_vibe_same_bucket():
    assert explain(Intent.SAME_VIBE, row(), PROFILE, match=SAME) == (
        "Same Vibe: metal like your Side A — energy 0.90 and valence 0.30 "
        "match (0.88 / 0.28) at 140 BPM."
    )


def test_same_vibe_related_bucket():
    assert explain(Intent.SAME_VIBE, row(), PROFILE, match=RELATED) == (
        "Same Vibe: rock, close to your Side A's metal — energy 0.90 and valence 0.30 "
        "match (0.88 / 0.28) at 140 BPM."
    )


def test_same_vibe_other_bucket():
    assert explain(Intent.SAME_VIBE, row(), PROFILE, match=OTHER) == (
        "Same Vibe: closest mood in the catalog (no metal tracks left) — energy 0.90 "
        "and valence 0.30 match (0.88 / 0.28) at 140 BPM."
    )


def test_same_vibe_without_genre_info_uses_the_plain_template():
    assert explain(Intent.SAME_VIBE, row(), PROFILE) == (
        "Same Vibe: energy 0.90 and valence 0.30 match your Side A (0.88 / 0.28) at 140 BPM."
    )
    assert explain(Intent.SAME_VIBE, row(), PROFILE, match=None) == explain(
        Intent.SAME_VIBE, row(), PROFILE
    )


# --- Deep Cut -----------------------------------------------------------------------------


def test_deep_cut_same_bucket():
    assert explain(Intent.DEEP_CUT_DISCOVERY, row(popularity=23), PROFILE, match=SAME) == (
        "Deep Cut: metal from an artist not on your Side A (popularity 23)."
    )


def test_deep_cut_related_bucket():
    assert explain(Intent.DEEP_CUT_DISCOVERY, row(popularity=23), PROFILE, match=RELATED) == (
        "Deep Cut: rock, close to your Side A's metal, from an artist not on it "
        "(popularity 23)."
    )


def test_deep_cut_other_bucket():
    assert explain(Intent.DEEP_CUT_DISCOVERY, row(popularity=23), PROFILE, match=OTHER) == (
        "Deep Cut: similar mood to your Side A (no metal tracks left) from an artist "
        "not on it (popularity 23)."
    )


@pytest.mark.parametrize("match", [SAME, RELATED, OTHER])
def test_deep_cut_mentions_popularity_only_when_the_row_has_it(match):
    assert "popularity" not in explain(Intent.DEEP_CUT_DISCOVERY, row(), PROFILE, match=match)
    assert "(popularity 0)" in explain(
        Intent.DEEP_CUT_DISCOVERY, row(popularity=0), PROFILE, match=match
    )


def test_deep_cut_without_genre_info_uses_the_plain_template():
    assert explain(Intent.DEEP_CUT_DISCOVERY, row(popularity=18), PROFILE) == (
        "Deep Cut: similar mood to your Side A from an artist not on it (popularity 18)."
    )


# --- Plot Twist ---------------------------------------------------------------------------

TWIST_PROFILE = {"energy": 0.80, "valence": 0.30, "tempo": 140.0}


def test_plot_twist_jump():
    match = GenreMatch(None, "pop", "metal")
    assert explain(
        Intent.PLOT_TWIST, row(energy=0.80, valence=0.75), TWIST_PROFILE, match=match
    ) == (
        "Plot Twist: jumps from metal to pop — keeps the energy (0.80) but flips the "
        "mood from valence 0.30 to 0.75."
    )


def test_plot_twist_stays_in_the_genre():
    match = GenreMatch(None, "metal", "metal")
    assert explain(
        Intent.PLOT_TWIST, row(energy=0.80, valence=0.75), TWIST_PROFILE, match=match
    ) == "Plot Twist: stays in metal but flips the mood from valence 0.30 to 0.75."


@pytest.mark.parametrize(
    "match",
    [None, GenreMatch(None, None, "metal"), GenreMatch(None, "pop", None), GenreMatch(None, None, None)],
)
def test_plot_twist_without_a_genre_on_either_side_uses_the_plain_template(match):
    assert explain(
        Intent.PLOT_TWIST, row(energy=0.80, valence=0.75), TWIST_PROFILE, match=match
    ) == "Plot Twist: keeps the energy (0.80) but flips the mood from valence 0.30 to 0.75."


# --- all notes ----------------------------------------------------------------------------


@pytest.mark.parametrize("match", [None, SAME, RELATED, OTHER, GenreMatch(None, "pop", "metal")])
@pytest.mark.parametrize("intent", list(Intent))
def test_transition_suffix_is_kept_and_notes_have_no_source_or_url(intent, match):
    note = explain(intent, row(tempo=144.0), PROFILE, previous_tempo=140.0, match=match)
    assert note.endswith(" Smooth transition from 140 to 144 BPM.")
    assert "Smooth" not in explain(intent, row(tempo=144.0), PROFILE, match=match)
    assert "Smooth" not in explain(
        intent, row(tempo=190.0), PROFILE, previous_tempo=140.0, match=match
    )
    for fragment in ("http", "via ", "Deezer", "SoundCloud", "iTunes", "Audius"):
        assert fragment not in note


# --- through the engine -------------------------------------------------------------------


def mixed_rows():
    return [
        drow("m1", ["metal"], energy=0.80, valence=0.40, tempo=138.0),
        drow("m2", ["Heavy Metal", "gritty"], energy=0.75, valence=0.42, tempo=144.0),
        drow("r1", ["rock"], energy=0.88, valence=0.32, tempo=141.0),
        drow("a1", ["indie"], energy=0.85, valence=0.33, tempo=90.0),
        drow("e1", ["electronic"], tempo=146.0),
        drow("j1", ["jazz"], energy=0.89, valence=0.31, tempo=150.0),
    ]


def rows_for(intent: Intent):
    """Plot Twist needs valence contrast with the Side A (0.30)."""
    if intent is not Intent.PLOT_TWIST:
        return mixed_rows()
    return [
        drow("e1", ["electronic"], valence=0.75, tempo=140.0),
        drow("m1", ["metal"], valence=0.68, tempo=143.0),
        drow("p1", ["pop"], valence=0.80, tempo=147.0),
        drow("n1", [], valence=0.70, tempo=100.0),
    ]


def note_genre_claims(note: str) -> tuple[str, str, str | None] | None:
    """(bucket, candidate genre, Side A genre) as stated by a Same Vibe or Deep Cut note."""
    if m := re.match(r"(?:Same Vibe|Deep Cut): (.+?) (?:like your Side A|from an artist not on your Side A)", note):
        return ("same", m.group(1), None)
    if m := re.match(r"(?:Same Vibe|Deep Cut): (.+?), close to your Side A's (.+?)(?: —|,)", note):
        return ("related", m.group(1), m.group(2))
    if m := re.search(r"\(no (.+?) tracks left\)", note):
        return ("other", "", m.group(1))
    return None


@pytest.mark.parametrize("intent", [Intent.SAME_VIBE, Intent.DEEP_CUT_DISCOVERY])
def test_notes_only_claim_genres_the_candidate_has(intent):
    rows = mixed_rows()
    result = run(metal_side_a(), intent, rows, limit=20, smooth=True)
    assert len(result.entries) == len(rows)
    by_id = {r.dataset_id: r for r in rows}
    for entry in result.entries:
        claim = note_genre_claims(entry.explainability_note)
        assert claim is not None, entry.explainability_note
        bucket, genre, side_a_genre = claim
        genres = canonical_genres(by_id[entry.row.dataset_id].tags)
        if bucket == "same":
            assert genre in genres
            assert genre in result.genre_profile.weights
        elif bucket == "related":
            assert genre in genres
            assert side_a_genre in result.genre_profile.weights
            assert side_a_genre in GENRE_RELATIONS[genre]
            assert side_a_genre not in genres
        else:
            # "no metal tracks left": the candidate has none, and no metal row
            # was left out of the selection.
            assert side_a_genre not in genres
            assert not (genres & GENRE_RELATIONS.get(side_a_genre, frozenset()))
            left_out = {r.dataset_id for r in rows} - {e.row.dataset_id for e in result.entries}
            assert not any(side_a_genre in canonical_genres(by_id[i].tags) for i in left_out)


def test_the_notes_of_each_bucket_come_from_the_engine():
    result = run(metal_side_a(), Intent.SAME_VIBE, mixed_rows(), limit=20, smooth=True)
    notes = {e.row.dataset_id: e.explainability_note for e in result.entries}
    assert notes["m1"].startswith("Same Vibe: metal like your Side A — energy 0.80")
    assert notes["m2"].startswith("Same Vibe: metal like your Side A — ")
    assert notes["r1"].startswith("Same Vibe: rock, close to your Side A's metal — ")
    assert notes["a1"].startswith("Same Vibe: alternative, close to your Side A's metal — ")
    assert notes["e1"].startswith(
        "Same Vibe: closest mood in the catalog (no metal tracks left) — "
    )
    assert notes["j1"].startswith(
        "Same Vibe: closest mood in the catalog (no metal tracks left) — "
    )


def test_a_mixed_side_a_names_the_genre_each_candidate_shares():
    side_a = [
        track("Side Artist", "Side Song", ["Metal"], feats()),
        track("Pop Artist", "Pop Song", ["Pop"], feats(0.7, 0.6, 118.0), n="2"),
    ]
    rows = [
        drow("m1", ["metal"], energy=0.85, valence=0.35),
        drow("p1", ["pop"], energy=0.7, valence=0.6, tempo=118.0),
        drow("both", ["metal", "pop"], energy=0.8, valence=0.45, tempo=130.0),
    ]
    result = run(side_a, Intent.SAME_VIBE, rows, limit=10, smooth=True)
    notes = {e.row.dataset_id: e.explainability_note for e in result.entries}
    assert notes["m1"].startswith("Same Vibe: metal like your Side A")
    assert notes["p1"].startswith("Same Vibe: pop like your Side A")
    # Both genres are on the Side A: the heavier one is named, and it is a real one.
    assert notes["both"].startswith("Same Vibe: metal like your Side A")


def test_plot_twist_notes_name_the_genres_of_both_sides():
    rows = [
        drow("e1", ["electronic"], valence=0.7, tempo=140.0),
        drow("m1", ["metal"], valence=0.65, tempo=140.0),
        drow("n1", [], valence=0.68, tempo=140.0),
    ]
    result = run(metal_side_a(), Intent.PLOT_TWIST, rows, limit=10, smooth=True)
    notes = {e.row.dataset_id: e.explainability_note for e in result.entries}
    assert notes["e1"].startswith("Plot Twist: jumps from metal to electronic — keeps the energy")
    assert notes["m1"].startswith("Plot Twist: stays in metal but flips the mood from valence 0.30 to 0.65.")
    assert notes["n1"].startswith("Plot Twist: keeps the energy")


@pytest.mark.parametrize("intent", list(Intent))
def test_without_genre_info_the_notes_are_the_plain_templates(intent):
    side_a = [track("Side Artist", "Side Song", features=feats())]
    result = run(side_a, intent, rows_for(intent), limit=20, smooth=True)
    assert result.entries
    for entry in result.entries:
        plain = explain(
            intent,
            entry.row,
            result.profile,
            None,
        )
        assert entry.explainability_note.startswith(plain.removesuffix("."))
        assert "like your Side A —" not in entry.explainability_note
        assert "close to your Side A's" not in entry.explainability_note
        assert "jumps from" not in entry.explainability_note


@pytest.mark.parametrize("intent", list(Intent))
def test_the_suffix_follows_the_smoothed_order_with_genre_notes(intent):
    result = run(metal_side_a(), intent, rows_for(intent), limit=20, smooth=True)
    assert len(result.entries) >= 3
    previous = None
    smooth_count = 0
    for entry in result.entries:
        note = entry.explainability_note
        if previous is not None and tempo_gap(previous, entry.row.tempo) <= SMOOTH_TRANSITION_BPM:
            suffix = f" Smooth transition from {previous:.0f} to {entry.row.tempo:.0f} BPM."
            assert note.endswith(suffix)
            smooth_count += 1
        else:
            assert "Smooth" not in note
        previous = entry.row.tempo
    assert smooth_count >= 1


async def test_service_rebuilds_genre_notes_on_the_final_order():
    rows = mixed_rows()
    response = await run_service(
        metal_side_a(),
        "SAME_VIBE",
        1800,
        [CatalogAdapter(catalog_for(rows))],
        VectorIndex.from_rows(rows),
        FeatureIndex.from_rows(rows),
    )
    assert response.reason is None
    assert len(response.side_b_tracks) == len(rows)
    by_id = {r.dataset_id: r for r in rows}
    previous = None
    for entry in response.side_b_tracks:
        row = by_id[entry.track.track_id.removeprefix("dz_")]
        note = entry.explainability_note
        assert re.match(
            r"Same Vibe: (metal like your Side A|\w+, close to your Side A's metal"
            r"|closest mood in the catalog \(no metal tracks left\)) — ",
            note,
        ), note
        if previous is not None and tempo_gap(previous, row.tempo) <= SMOOTH_TRANSITION_BPM:
            assert note.endswith(
                f" Smooth transition from {previous:.0f} to {row.tempo:.0f} BPM."
                " (from our mood catalog)"
            )
        else:
            assert "Smooth" not in note
            assert note.endswith(" (from our mood catalog)")
        previous = row.tempo
