"""POST /recommend-side-b/replace: one slot, live first, catalog fallback."""

import logging
import random
import re
import time

import httpx
import pytest
from discovery_helpers import FakeProvider, dtrack
from fastapi.testclient import TestClient
from helpers import make_settings
from test_engine import drow
from test_recommend_side_b import CatalogAdapter, catalog_for, pm, playable, with_deadline
from test_side_b_live import (
    catalog_transport,
    dataset,
    rich_provider,
    side_a,
)

from app.config import get_settings
from app.dataset import FeatureIndex
from app.main import app
from app.models.side_b import ReplaceSideBRequest, ReplaceSideBResponse, replace_budget
from app.models.track import AudioFeatures, Source, Track
from app.recommender import VectorIndex
from app.recommender.models import FallbackReason, Intent, Origin
from app.recommender.replace import (
    NEIGHBOUR_TEMPO_SCALE_BPM,
    build_replacement,
    neighbour_factor,
)
from app.routers.search import (
    get_adapters,
    get_feature_index,
    get_http_client,
    get_vector_index,
)

SAME = "SAME_VIBE"
DEEP = "DEEP_CUT_DISCOVERY"
TWIST = "PLOT_TWIST"

REPLACE_LINE = re.compile(
    r"^side b replace: intent=(\w+) index=(\d+) budget=(-?\d+) (live|catalog|none) "
    r"fallback=(\w+) cache_hits=(\d+) live_requests=(\d+) "
    r"catalog=(available|unavailable) "
    r"languages=(any|[a-z]{2}(?:,[a-z]{2}){0,11}) "
    r"lang_in=(\d+) lang_unknown=(\d+) lang_out=(\d+)$"
)


def b_track(
    n: int, artist: str | None = None, duration: int = 200, tempo: float | None = 130.0
) -> Track:
    features = (
        AudioFeatures(energy=0.8, valence=0.3, tempo=tempo) if tempo is not None else None
    )
    return playable(
        Source.DEEZER,
        f"b{n}",
        artist or f"B Artist {n}",
        f"B Song {n}",
        duration,
        features,
    )


def side_b(count: int = 6, **kwargs) -> list[Track]:
    return [b_track(i, **kwargs) for i in range(count)]


async def replace(
    intent=SAME,
    provider=None,
    current=None,
    index=2,
    max_side_sec=1800,
    seed=1,
    rows=None,
    settings=None,
    exclude=(),
    adapter=None,
    side=None,
):
    rows = rows if rows is not None else dataset()
    adapter = adapter or CatalogAdapter(catalog_for(rows))
    response = await build_replacement(
        side or side_a(),
        Intent(intent),
        max_side_sec,
        current if current is not None else side_b(),
        index,
        vector_index=VectorIndex.from_rows(rows),
        feature_index=FeatureIndex.from_rows(rows),
        adapters=[adapter],
        client=None,
        settings=settings or make_settings(),
        live=provider,
        rng=random.Random(seed),
        exclude_track_ids=exclude,
    )
    replace.adapter = adapter  # type: ignore[attr-defined]
    return response


# --- budget -------------------------------------------------------------------------


def test_the_budget_is_the_capacity_minus_the_other_tracks():
    tracks = [b_track(0, duration=300), b_track(1, duration=400), b_track(2, duration=500)]
    assert replace_budget(1800, tracks, 1) == 1800 - 300 - 500
    assert replace_budget(1800, tracks, 0) == 1800 - 400 - 500
    assert replace_budget(1800, tracks[:1], 0) == 1800


def test_the_budget_can_be_zero_or_negative():
    tracks = [b_track(0), b_track(1, duration=1700)]
    assert replace_budget(1800, tracks, 0) == 100
    assert replace_budget(1800, [b_track(0), b_track(1, duration=1800)], 0) == 0
    assert replace_budget(1800, [b_track(0), b_track(1, duration=2000)], 0) == -200


async def test_the_replacement_fits_the_budget():
    # Others use 5 * 280 = 1400 s of 1800 s: 400 s left, and the pool has 300 s tracks.
    provider = FakeProvider(
        charts={"metal": [dtrack(f"c{i}", f"Chart Band {i}", f"Chart {i}", duration=300) for i in range(5)]
                + [dtrack("big", "Big Band", "Too Long", duration=420)]}
    )
    response = await replace(provider=provider, current=side_b(6, duration=280))
    assert response.entry is not None
    assert response.entry.track.duration_sec <= 400
    assert response.entry.track.title != "Too Long"


async def test_a_replacement_that_exactly_fills_the_budget_is_allowed():
    provider = FakeProvider(charts={"metal": [dtrack("x", "Exact Band", "Exact", duration=400)]})
    response = await replace(provider=provider, current=side_b(6, duration=280))
    assert response.entry is not None and response.entry.track.duration_sec == 400


# --- validation (422) ------------------------------------------------------------------


def request_body(current=None, index=2, max_side_sec=1800, **extra):
    return {
        "side_a_tracks": [t.model_dump(mode="json") for t in side_a()],
        "intent": SAME,
        "max_side_sec": max_side_sec,
        "side_b_tracks": [t.model_dump(mode="json") for t in (current if current is not None else side_b())],
        "replace_index": index,
        **extra,
    }


def test_a_valid_request_parses():
    request = ReplaceSideBRequest.model_validate(request_body())
    assert request.replace_index == 2 and request.exclude_track_ids == []


@pytest.mark.parametrize(
    "mutate",
    [
        lambda body: body.update(replace_index=6),
        lambda body: body.update(replace_index=100),
        lambda body: body.update(replace_index=-1),
        lambda body: body.update(side_b_tracks=[]),
        lambda body: body.update(side_b_tracks=body["side_b_tracks"][:1] * 61),
        lambda body: body.update(side_a_tracks=[]),
        lambda body: body.update(max_side_sec=59),
        lambda body: body.update(max_side_sec=2701),
        lambda body: body.update(intent="NOPE"),
        lambda body: body.pop("replace_index"),
        lambda body: body.pop("side_b_tracks"),
        lambda body: body.update(exclude_track_ids=["zz_1"]),
        lambda body: body.update(exclude_track_ids=[f"dz_{i}" for i in range(301)]),
    ],
)
def test_invalid_requests_are_rejected(mutate):
    body = request_body()
    mutate(body)
    with pytest.raises(ValueError):
        ReplaceSideBRequest.model_validate(body)


def test_no_time_left_is_rejected():
    # Others: 5 * 400 s = 2000 s, over the 1800 s capacity.
    with pytest.raises(ValueError, match="no time"):
        ReplaceSideBRequest.model_validate(request_body(current=side_b(6, duration=400)))
    # Others fill the side exactly (5 * 360 s): a budget of 0.
    others = [b_track(i, duration=360) for i in range(6)]
    assert replace_budget(1800, others, 0) == 0
    with pytest.raises(ValueError, match="no time"):
        ReplaceSideBRequest.model_validate(request_body(current=others, index=0))


def test_one_second_of_budget_is_accepted():
    others = [b_track(0), *[b_track(i, duration=359) for i in range(1, 6)]]
    assert replace_budget(1800, others, 0) == 5
    ReplaceSideBRequest.model_validate(request_body(current=others, index=0))


def test_the_index_may_be_the_last_track():
    ReplaceSideBRequest.model_validate(request_body(index=5))


# --- exclusions ------------------------------------------------------------------------


async def test_the_replacement_is_never_a_current_side_a_or_excluded_track():
    current = side_b(4)
    ids = {t.track_id for t in current}
    # A live track that is the same song as a current one under another ID, and
    # one that is the Side A song.
    provider = rich_provider(
        charts={
            "metal": [
                dtrack("same1", "B Artist 0", "B Song 0"),
                dtrack("sa", "Slipknot", "Psychosocial"),
                dtrack("m0", "M Band 0", "M Song 0"),
                dtrack("m1", "M Band 1", "M Song 1"),
                dtrack("m2", "M Band 2", "M Song 2"),
            ]
        },
        tops={}, trending={}, itunes={}, related={},
    )
    for seed in range(15):
        response = await replace(provider=provider, current=current, index=1, seed=seed,
                                 exclude=["dz_m0"])
        track = response.entry.track
        assert track.track_id not in ids
        assert track.track_id not in {"dz_same1", "dz_sa", "dz_m0"}
        assert track.title not in {"B Song 0", "Psychosocial"}


async def test_the_replaced_track_is_excluded_too():
    only = dtrack("b1", "Other Artist", "Other Song")
    provider = FakeProvider(charts={"metal": [only]})
    # `dz_b1` is the track being replaced.
    response = await replace(provider=provider, current=side_b(4), index=1,
                             rows=[drow("z", artist="Z")], adapter=CatalogAdapter({}))
    assert response.entry is None


async def test_excluded_ids_apply_to_the_catalog_path():
    off = make_settings(side_b_live_enabled=False)
    seen: set[str] = set()
    for seed in range(12):
        response = await replace(settings=off, seed=seed)
        seen.add(response.entry.track.track_id)
    assert len(seen) > 1
    for seed in range(12):
        response = await replace(settings=off, seed=seed, exclude=sorted(seen)[:-1])
        assert response.entry is None or response.entry.track.track_id not in sorted(seen)[:-1]


# --- artist caps against the other tracks ---------------------------------------------------


def with_filler(tracks):
    """Add popular filler so that `tracks` (ranks 1-3) are the lower half of a chart."""
    return [
        *tracks,
        *[dtrack(f"hi{i}", f"Hit Band {i}", f"Hit {i}", rank=1000 + i) for i in range(len(tracks))],
    ]


def one_artist_provider(artist: str):
    return FakeProvider(
        charts={
            "metal": with_filler(
                [
                    dtrack("a1", artist, "First", rank=1),
                    dtrack("a2", artist, "Second", rank=2),
                    dtrack("o1", "Free Artist", "Free", rank=3),
                ]
            )
        }
    )


async def test_same_vibe_allows_two_tracks_per_artist_counting_the_others():
    # One other track by "Busy Band": a second one is allowed.
    current = [b_track(0, "Busy Band"), b_track(1), b_track(2)]
    picked = {
        (await replace(provider=one_artist_provider("Busy Band"), current=current, index=2, seed=s))
        .entry.track.artist
        for s in range(10)
    }
    assert "Busy Band" in picked
    # Two others by "Busy Band": a third is not.
    current = [b_track(0, "Busy Band"), b_track(1, "Busy Band"), b_track(2)]
    for seed in range(10):
        response = await replace(
            provider=one_artist_provider("Busy Band"), current=current, index=2, seed=seed
        )
        assert response.entry.track.artist != "Busy Band"


async def test_deep_cut_allows_one_track_per_artist_counting_the_others():
    current = [b_track(0, "Busy Band"), b_track(1), b_track(2)]
    for seed in range(10):
        response = await replace(
            DEEP, one_artist_provider("Busy Band"), current=current, index=2, seed=seed
        )
        assert response.entry.track.artist == "Free Artist"


async def test_the_replaced_slots_own_artist_does_not_count():
    # The replaced track is the only one by "Busy Band": another one is fine.
    current = [b_track(0, "Busy Band"), b_track(1), b_track(2)]
    provider = FakeProvider(
        charts={"metal": with_filler([dtrack("a1", "Busy Band", "Fresh Song", rank=1)])}
    )
    response = await replace(DEEP, provider, current=current, index=0)
    assert response.entry is not None and response.entry.track.artist == "Busy Band"


async def test_artist_caps_hold_on_the_catalog_path():
    rows = [
        drow("c1", artist="Busy Band", title="Cat One", tags=["metal"], energy=0.9, valence=0.3),
        drow("c2", artist="Free Band", title="Cat Two", tags=["metal"], energy=0.9, valence=0.3),
    ]
    current = [b_track(0, "Busy Band"), b_track(1), b_track(2)]
    for seed in range(10):
        response = await replace(
            DEEP, None, rows=rows, current=current, index=2, seed=seed
        )
        assert response.entry.track.artist == "Free Band"


# --- tempo preference ---------------------------------------------------------------------------


def test_the_neighbour_factor_counts_half_and_double_tempo_as_equal():
    assert neighbour_factor(140.0, [70.0]) == 1.0
    assert neighbour_factor(70.0, [140.0]) == 1.0
    assert neighbour_factor(100.0, [100.0, 100.0]) == 1.0
    assert neighbour_factor(100.0, []) == 1.0


def test_the_neighbour_factor_falls_with_the_mean_gap():
    import math

    assert neighbour_factor(100.0, [110.0]) == pytest.approx(math.exp(-10 / NEIGHBOUR_TEMPO_SCALE_BPM))
    # Mean of the gaps to both neighbours: (0 + 20) / 2.
    assert neighbour_factor(100.0, [100.0, 120.0]) == pytest.approx(
        math.exp(-10 / NEIGHBOUR_TEMPO_SCALE_BPM)
    )
    assert 0 < neighbour_factor(100.0, [200.0 + 33.0]) < neighbour_factor(100.0, [110.0]) < 1


def tempo_rows():
    return [
        *dataset(),
        # Equal mood, different tempo: the tempo of the neighbours decides.
        drow("fast", artist="Fast Artist", title="Fast Song", tags=["metal"],
             energy=0.9, valence=0.3, tempo=140.0, danceability=0.5),
        drow("slow", artist="Slow Artist", title="Slow Song", tags=["metal"],
             energy=0.9, valence=0.3, tempo=100.0, danceability=0.5),
    ]


def tempo_provider():
    return FakeProvider(
        charts={
            "metal": [
                dtrack("f", "Fast Artist", "Fast Song"),
                dtrack("s", "Slow Artist", "Slow Song"),
            ]
        }
    )


async def fast_share(neighbour_tempo: float, runs: int = 120) -> float:
    current = [
        b_track(0, tempo=neighbour_tempo),
        b_track(1, tempo=130.0),
        b_track(2, tempo=neighbour_tempo),
    ]
    fast = 0
    for seed in range(runs):
        response = await replace(
            provider=tempo_provider(), rows=tempo_rows(), current=current, index=1, seed=seed
        )
        fast += response.entry.track.artist == "Fast Artist"
    return fast / runs


async def test_a_replacement_is_drawn_toward_the_neighbours_tempo():
    near_fast = await fast_share(140.0)
    near_slow = await fast_share(100.0)
    assert near_fast > near_slow + 0.4
    assert near_fast > 0.7 and near_slow < 0.5


async def test_the_tempo_preference_is_deterministic_for_a_seed():
    current = [b_track(0, tempo=140.0), b_track(1), b_track(2, tempo=140.0)]
    results = [
        (await replace(provider=tempo_provider(), rows=tempo_rows(), current=current, index=1, seed=9))
        .entry.track.track_id
        for _ in range(3)
    ]
    assert len(set(results)) == 1


async def test_the_first_slot_prefers_the_tempo_where_side_a_ends():
    # Side A's last tempo is 130: the first slot leans toward it.
    rows = [
        *dataset(),
        drow("near", artist="Near Artist", title="Near Song", tags=["metal"], energy=0.9, valence=0.3, tempo=132.0, danceability=0.5),
        drow("far", artist="Far Artist", title="Far Song", tags=["metal"], energy=0.9, valence=0.3, tempo=70.0, danceability=0.5),
    ]
    provider = FakeProvider(
        charts={"metal": [dtrack("n", "Near Artist", "Near Song"), dtrack("f", "Far Artist", "Far Song")]}
    )
    near = 0
    for seed in range(80):
        response = await replace(provider=provider, rows=rows, current=[b_track(0, tempo=None)], index=0, seed=seed)
        near += response.entry.track.artist == "Near Artist"
    assert near > 60


# --- live first, catalog fallback ------------------------------------------------------------------------


@pytest.mark.parametrize("intent", [SAME, DEEP, TWIST])
async def test_live_is_used_first_and_the_catalog_is_untouched(intent):
    response = await replace(intent, rich_provider())
    assert response.entry is not None and response.reason is None
    assert response.entry.origin is Origin.LIVE
    assert response.fallback_reason is FallbackReason.NONE
    assert replace.adapter.calls == 0  # type: ignore[attr-defined]
    assert not response.entry.explainability_note.endswith("(from our mood catalog)")


async def test_an_empty_live_result_falls_back_to_the_catalog():
    response = await replace(provider=FakeProvider())
    assert response.entry is not None
    assert response.entry.origin is Origin.CATALOG
    assert response.entry.explainability_note.endswith(" (from our mood catalog)")
    assert response.fallback_reason is FallbackReason.TOO_FEW_LIVE


@pytest.mark.parametrize(
    "provider,reason",
    [
        (lambda: FakeProvider(fail={"timeout": 2}), FallbackReason.LIVE_TIMEOUT),
        (lambda: FakeProvider(fail={"rate_limited": 1}), FallbackReason.LIVE_RATE_LIMITED),
        (lambda: FakeProvider(fail={"error": 1}), FallbackReason.LIVE_ERROR),
        (lambda: FakeProvider(), FallbackReason.TOO_FEW_LIVE),
    ],
)
async def test_fallback_reasons(provider, reason):
    response = await replace(provider=provider())
    assert response.entry.origin is Origin.CATALOG
    assert response.fallback_reason is reason


async def test_a_live_timeout_falls_back_to_the_catalog():
    started = time.monotonic()
    provider = rich_provider(delay=3.0)
    response = await replace(provider=provider, settings=with_deadline(0.5))
    assert time.monotonic() - started < 2.0
    assert response.entry.origin is Origin.CATALOG
    assert response.fallback_reason is FallbackReason.LIVE_TIMEOUT
    assert provider.cancelled > 0


async def test_live_disabled_uses_the_catalog_and_never_calls_the_provider():
    provider = rich_provider()
    response = await replace(provider=provider, settings=make_settings(side_b_live_enabled=False))
    assert response.entry.origin is Origin.CATALOG
    assert response.fallback_reason is FallbackReason.LIVE_DISABLED
    assert provider.calls == []


LEAK = "Duality Slipknot https://cdn.example.com/live.mp3 secret-token"


@pytest.mark.parametrize("step", ["provider", "build_pool", "select_live", "explain_live"])
async def test_an_exception_in_the_live_path_falls_back_to_the_catalog(step, caplog, monkeypatch):
    from app.recommender import resolve

    caplog.set_level(logging.INFO)

    def broken(*args, **kwargs):
        raise RuntimeError(LEAK)

    provider = rich_provider(error=RuntimeError(LEAK)) if step == "provider" else rich_provider()
    if step != "provider":
        monkeypatch.setattr(resolve, step, broken)
    response = await replace(provider=provider)
    assert response.entry is not None and response.entry.origin is Origin.CATALOG
    assert response.fallback_reason is FallbackReason.LIVE_ERROR
    warnings = [r for r in caplog.records if r.levelno >= logging.WARNING]
    assert len(warnings) == 1 and warnings[0].getMessage().endswith("live_error=RuntimeError")
    for fragment in ("Duality", "Slipknot", "http", "secret-token", "cdn.example.com"):
        assert fragment not in caplog.text


# --- no replacement -----------------------------------------------------------------------------------------


async def test_nothing_that_fits_gives_no_replacement():
    # 100 s of budget, and every track is 200 s.
    current = [b_track(0), *[b_track(i, duration=340) for i in range(1, 6)]]
    assert replace_budget(1800, current, 0) == 100
    response = await replace(provider=rich_provider(), current=current, index=0)
    assert response.entry is None
    assert response.reason is not None and response.reason.value == "no_replacement"
    assert response.profile_match.exact == 1


async def test_no_live_and_no_catalog_gives_no_replacement():
    response = await replace(provider=FakeProvider(), adapter=CatalogAdapter({}))
    assert response.entry is None and response.reason.value == "no_replacement"


async def test_an_unusable_side_a_gives_no_replacement():
    unusable = [playable(Source.DEEZER, "b", " ", " ")]
    response = await replace(provider=rich_provider(), side=unusable)
    assert response.entry is None and response.reason.value == "no_replacement"
    assert response.profile_match.ignored == 1


def test_the_response_contract():
    with pytest.raises(ValueError):
        ReplaceSideBResponse.model_validate(
            {"entry": None, "reason": None, "profile_match": pm(exact=1), "fallback_reason": "none"}
        )
    with pytest.raises(ValueError):
        ReplaceSideBResponse.model_validate(
            {"entry": None, "reason": "other", "profile_match": pm(exact=1), "fallback_reason": "none"}
        )
    ok = ReplaceSideBResponse.model_validate(
        {"entry": None, "reason": "no_replacement", "profile_match": pm(exact=1), "fallback_reason": "none"}
    )
    assert ok.entry is None


# --- notes -------------------------------------------------------------------------------------------------


async def test_the_note_has_a_transition_from_the_previous_track_in_the_list():
    rows = [drow("r1", artist="Only Band", title="Only Song", tags=["metal"], energy=0.9, valence=0.3, tempo=130.0)]
    current = [b_track(0, tempo=100.0), b_track(1, tempo=128.0), b_track(2, tempo=200.0)]
    response = await replace(provider=None, rows=rows, current=current, index=2)
    note = response.entry.explainability_note
    assert response.entry.origin is Origin.CATALOG
    assert note.endswith("Smooth transition from 128 to 130 BPM. (from our mood catalog)")


async def test_no_transition_for_the_first_slot_or_after_a_big_jump():
    rows = [drow("r1", artist="Only Band", title="Only Song", tags=["metal"], energy=0.9, valence=0.3, tempo=130.0)]
    first = await replace(provider=None, rows=rows, current=side_b(3), index=0)
    assert "Smooth" not in first.entry.explainability_note
    jump = await replace(
        provider=None, rows=rows, current=[b_track(0, tempo=70.0), b_track(1)], index=1
    )
    assert "Smooth" not in jump.entry.explainability_note


async def test_a_live_note_marks_the_transition_as_estimated():
    provider = FakeProvider(charts={"metal": [dtrack("n", "Near Artist", "Near Song")]})
    rows = [*dataset(), drow("near", artist="Near Artist", title="Near Song", tags=["metal"], energy=0.9, valence=0.3, tempo=130.0)]
    current = [b_track(0), b_track(1, tempo=128.0), b_track(2)]
    response = await replace(provider=provider, rows=rows, current=current, index=2)
    # The dataset has the song, so its tempo is exact and so is the previous one.
    assert response.entry.origin is Origin.LIVE
    assert response.entry.explainability_note.endswith("Smooth transition from 128 to 130 BPM.")
    estimated = await replace(provider=provider, current=current, index=2)
    assert re.search(r"Smooth transition from 128 to \d+ BPM \(estimated\)\.$", estimated.entry.explainability_note) or "Smooth" not in estimated.entry.explainability_note


async def test_a_previous_track_without_features_makes_the_transition_estimated():
    rows = [drow("r1", artist="Only Band", title="Only Song", tags=["metal"], energy=0.9, valence=0.3, tempo=130.0)]
    previous = b_track(1, tempo=None)
    previous = previous.model_copy(update={"artist": "Slipknot", "title": "Duality"})
    # Slipknot is in the dataset (artist tier): about 140 BPM, estimated.
    data = [*rows, drow("s0", artist="Slipknot", title="Other", tags=["metal"], tempo=131.0)]
    response = await replace(provider=None, rows=data, current=[b_track(0), previous, b_track(2)], index=2)
    note = response.entry.explainability_note
    assert "(estimated)" in note or "Smooth" not in note


async def test_catalog_notes_never_name_a_source_or_url():
    response = await replace(provider=None)
    note = response.entry.explainability_note.lower()
    assert "http" not in note
    for word in ("deezer", "audius", "itunes", "soundcloud"):
        assert word not in note


# --- determinism ---------------------------------------------------------------------------------------------


async def test_the_same_seed_gives_the_same_replacement():
    one = await replace(provider=rich_provider(), seed=5)
    two = await replace(provider=rich_provider(), seed=5)
    assert one.model_dump() == two.model_dump()


async def test_different_seeds_give_different_replacements():
    picked = {
        (await replace(provider=rich_provider(), seed=s)).entry.track.track_id for s in range(12)
    }
    assert len(picked) > 3


async def test_the_global_random_module_is_never_used(monkeypatch):
    def boom(*args, **kwargs):
        raise AssertionError("the global random module was used")

    for name in ("random", "choice", "choices", "sample", "randint", "randrange", "shuffle"):
        monkeypatch.setattr(random, name, boom)
    for intent in (SAME, DEEP, TWIST):
        assert (await replace(intent, rich_provider())).entry is not None
    assert (await replace(provider=None)).entry is not None


# --- logging ----------------------------------------------------------------------------------------------------


def replace_lines(caplog):
    return [
        m
        for r in caplog.records
        if r.name == "app.recommender.replace" and (m := REPLACE_LINE.match(r.getMessage()))
    ]


async def test_one_info_line_per_request(caplog):
    caplog.set_level(logging.DEBUG)
    provider = rich_provider()
    response = await replace(provider=provider, current=side_b(6, duration=280), index=3)
    (match,) = replace_lines(caplog)
    assert match.group(1, 2, 3, 4, 5) == ("SAME_VIBE", "3", "400", "live", "none")
    assert match.group(6) == "0" and int(match.group(7)) == provider.requests_made
    record = next(r for r in caplog.records if REPLACE_LINE.match(r.getMessage()))
    assert record.levelno == logging.INFO
    for fragment in (
        response.entry.track.title, response.entry.track.artist, "Duality", "http",
        "cdn.example.com", "B Song", "Slipknot",
    ):
        assert fragment not in "\n".join(r.getMessage() for r in caplog.records)


async def test_the_line_for_a_catalog_result_and_for_none(caplog):
    caplog.set_level(logging.INFO)
    await replace(provider=None, settings=make_settings(side_b_live_enabled=False))
    await replace(provider=FakeProvider(), adapter=CatalogAdapter({}))
    first, second = replace_lines(caplog)
    assert first.group(4, 5, 6, 7) == ("catalog", "live_disabled", "0", "0")
    assert second.group(4, 5) == ("none", "too_few_live")


# --- endpoint --------------------------------------------------------------------------------------------------


@pytest.fixture
def endpoint():
    def factory(client, rows=None, settings=None):
        rows = rows if rows is not None else dataset()
        app.dependency_overrides[get_settings] = lambda: settings or make_settings()
        app.dependency_overrides[get_http_client] = lambda: client
        app.dependency_overrides[get_adapters] = lambda: [CatalogAdapter(catalog_for(rows))]
        app.dependency_overrides[get_feature_index] = lambda: FeatureIndex.from_rows(rows)
        app.dependency_overrides[get_vector_index] = lambda: VectorIndex.from_rows(rows)
        return TestClient(app)

    yield factory
    app.dependency_overrides.clear()


def test_the_endpoint_returns_the_documented_shape(endpoint):
    client = endpoint(None)
    response = client.post("/recommend-side-b/replace", json=request_body())
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"entry", "reason", "profile_match", "fallback_reason"}
    assert body["reason"] is None
    assert set(body["entry"]) == {"track", "explainability_note", "origin", "language"}
    assert body["profile_match"] == pm(exact=1)
    assert body["fallback_reason"] == "live_disabled"


def test_the_endpoint_answers_200_with_a_null_entry_when_nothing_fits(endpoint):
    current = [b_track(0), *[b_track(i, duration=340) for i in range(1, 6)]]
    client = endpoint(None)
    response = client.post("/recommend-side-b/replace", json=request_body(current=current, index=0))
    assert response.status_code == 200
    body = response.json()
    assert body["entry"] is None and body["reason"] == "no_replacement"
    assert body["profile_match"] == pm(exact=1)


@pytest.mark.parametrize(
    "body",
    [
        request_body(index=6),
        request_body(index=-1),
        request_body(current=side_b(6, duration=400)),
        request_body(current=[]),
        request_body(exclude_track_ids=["nope"]),
    ],
    ids=["index-too-big", "index-negative", "no-budget", "empty-side-b", "bad-exclude-id"],
)
def test_the_endpoint_returns_422_for_invalid_requests(endpoint, body):
    client = endpoint(None)
    assert client.post("/recommend-side-b/replace", json=body).status_code == 422


def test_the_endpoint_honours_exclude_track_ids(endpoint):
    client = endpoint(None)
    first = client.post("/recommend-side-b/replace", json=request_body()).json()["entry"]
    excluded = first["track"]["track_id"]
    for _ in range(5):
        body = client.post(
            "/recommend-side-b/replace", json=request_body(exclude_track_ids=[excluded])
        ).json()
        assert body["entry"] is None or body["entry"]["track"]["track_id"] != excluded


def test_the_endpoint_uses_half_the_request_cap_and_the_shared_cache(endpoint, caplog):
    caplog.set_level(logging.INFO)
    seen: list[httpx.Request] = []
    client = endpoint(
        catalog_transport(seen),
        settings=make_settings(side_b_live_request_cap=8, side_b_live_artist_sample=1),
    )
    for _ in range(2):
        assert client.post("/recommend-side-b/replace", json=request_body()).status_code == 200
    first, second = replace_lines(caplog)
    assert int(first.group(7)) <= 4 and int(second.group(7)) <= 4
    assert int(first.group(6)) == 0
    assert int(second.group(6)) > 0
    assert len(seen) == int(first.group(7)) + int(second.group(7))
    assert first.group(4) == "live"


def test_the_endpoint_cap_is_half_of_the_full_one(endpoint):
    seen: list[httpx.Request] = []
    client = endpoint(catalog_transport(seen), settings=make_settings(side_b_live_request_cap=20))
    client.post("/recommend-side-b/replace", json=request_body())
    assert 0 < len(seen) <= 10


def test_the_endpoint_falls_back_when_every_source_fails(endpoint):
    def broken(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={})

    client = endpoint(httpx.AsyncClient(transport=httpx.MockTransport(broken)))
    body = client.post("/recommend-side-b/replace", json=request_body()).json()
    assert body["entry"]["origin"] == "catalog"
    assert body["fallback_reason"] == "live_rate_limited"


def test_the_full_side_b_endpoint_still_answers_next_to_it(endpoint):
    client = endpoint(None)
    full = {k: v for k, v in request_body().items() if k in {"side_a_tracks", "intent", "max_side_sec"}}
    assert client.post("/recommend-side-b", json=full).status_code == 200

