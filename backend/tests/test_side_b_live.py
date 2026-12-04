"""Side B with live discovery first: fallback triggers, exclusions, notes, logging."""

import logging
import random
import re
import time
from collections import Counter

import httpx
import pytest
from discovery_helpers import FakeProvider, dtrack, metal_rows, related
from fastapi.testclient import TestClient
from helpers import load_fixture, make_settings
from test_engine import drow
from test_recommend_side_b import (
    SIDE_B_LINE,
    CatalogAdapter,
    catalog_for,
    payload,
    playable,
    side_b_lines,
    with_deadline,
)

from app.config import get_settings
from app.dataset import FeatureIndex
from app.main import app
from app.models.side_b import RecommendSideBResponse, SideBEntry
from app.models.track import Source
from app.recommender import VectorIndex
from app.recommender.discovery import LiveDiscovery
from app.recommender.live_cache import LiveCache
from app.recommender.models import FallbackReason, Intent, Origin
from app.recommender.resolve import LIVE_DEADLINE_SHARE, build_side_b
from app.recommender.smoothing import SMOOTH_TRANSITION_BPM, tempo_gap
from app.routers.search import (
    get_adapters,
    get_feature_index,
    get_http_client,
    get_vector_index,
)

SAME = "SAME_VIBE"
DEEP = "DEEP_CUT_DISCOVERY"
TWIST = "PLOT_TWIST"
SOURCE_WORDS = [s.value.lower() for s in Source]


# --- scenario -----------------------------------------------------------------------


def dataset():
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
        # Contrast for Plot Twist: valence 0.55 above the metal Side A.
        *[
            drow(
                f"h{i}", artist=f"Happy {i}", tags=["latin"], energy=0.8, valence=0.85,
                tempo=100.0 + 3 * i,
            )
            for i in range(1, 6)
        ],
    ]


def side_a():
    return [playable(Source.DEEZER, "sa1", "Slipknot", "Psychosocial")]


def chart(prefix: str, n: int, start_rank: int = 1000, source=Source.DEEZER):
    return [
        dtrack(
            f"{prefix}{i}",
            f"{prefix.upper()} Band {i}",
            f"{prefix.upper()} Song {i}",
            rank=start_rank * (i + 1),
            source=source,
        )
        for i in range(n)
    ]


def rich_provider(**overrides) -> FakeProvider:
    """A provider with far more tracks than one side needs, for every intent."""
    config = dict(
        artists={"Slipknot": "117"},
        related={"117": [related("1327", "Korn"), related("935", "Drowning Pool")]},
        tops={
            "117": [dtrack("o1", "Slipknot", "Own One"), dtrack("o2", "Slipknot", "Own Two")],
            "1327": [dtrack(f"k{i}", "Korn", f"Korn Song {i}", rank=i * 10_000) for i in range(1, 5)],
            "935": [dtrack(f"p{i}", "Drowning Pool", f"Pool Song {i}", rank=i * 9_000) for i in range(1, 5)],
        },
        charts={"metal": chart("m", 30), "latin": chart("l", 14), "reggae": chart("r", 14)},
        trending={
            "metal": chart("am", 6, 5, Source.AUDIUS),
            "latin": chart("al", 6, 5, Source.AUDIUS),
            "reggae": chart("ar", 6, 5, Source.AUDIUS),
        },
        itunes={"Korn": [dtrack("ik1", "Korn", "Itunes Korn", rank=None, source=Source.ITUNES)]},
    )
    config.update(overrides)
    return FakeProvider(**config)


async def run(
    intent,
    provider,
    rows=None,
    seed=1,
    settings=None,
    max_side_sec=1800,
    side=None,
    exclude=(),
    adapter=None,
):
    rows = rows if rows is not None else dataset()
    adapter = adapter or CatalogAdapter(catalog_for(rows))
    response = await build_side_b(
        side or side_a(),
        Intent(intent),
        max_side_sec,
        vector_index=VectorIndex.from_rows(rows),
        feature_index=FeatureIndex.from_rows(rows),
        adapters=[adapter],
        client=None,
        settings=settings or make_settings(),
        live=provider,
        rng=random.Random(seed),
        exclude_track_ids=exclude,
    )
    run.adapter = adapter  # type: ignore[attr-defined]
    return response


def mix(response) -> Counter:
    return Counter(e.origin.value for e in response.side_b_tracks)


def total(response) -> int:
    return sum(e.track.duration_sec for e in response.side_b_tracks)


def track_ids(response) -> list[str]:
    return [e.track.track_id for e in response.side_b_tracks]


def notes(response) -> list[str]:
    return [e.explainability_note for e in response.side_b_tracks]


def comparable(response) -> dict:
    """The response without what legitimately differs between two runs."""
    data = response.model_dump(mode="json")
    data.pop("fallback_reason")
    return data


# --- live first -------------------------------------------------------------------------


@pytest.mark.parametrize("intent", [SAME, DEEP, TWIST])
async def test_live_tracks_fill_the_side_and_the_catalog_is_not_touched(intent):
    provider = rich_provider()
    response = await run(intent, provider)
    assert response.reason is None
    assert mix(response) == {"live": len(response.side_b_tracks)}
    assert response.fallback_reason is FallbackReason.NONE
    assert run.adapter.calls == 0  # type: ignore[attr-defined]
    assert total(response) <= 1800
    assert total(response) >= 0.85 * 1800
    assert response.source_mix.model_dump() == {"live": len(response.side_b_tracks), "catalog": 0}


@pytest.mark.parametrize("intent", [SAME, DEEP, TWIST])
async def test_nothing_repeats_and_side_a_never_returns(intent):
    response = await run(intent, rich_provider())
    ids = track_ids(response)
    assert len(ids) == len(set(ids))
    titles = [e.track.title for e in response.side_b_tracks]
    assert "Psychosocial" not in titles
    cap = 1 if intent == DEEP else 2
    artists = Counter(e.track.artist.casefold() for e in response.side_b_tracks)
    assert max(artists.values()) <= cap


async def test_live_picks_get_the_dataset_enrichment_like_any_track():
    rows = [*dataset(), drow("x1", artist="M Band 3", title="M Song 3", tags=["metal"], tempo=150.0)]
    response = await run(SAME, rich_provider(), rows=rows)
    enriched = [
        e for e in response.side_b_tracks if e.track.title == "M Song 3"
    ]
    for entry in enriched:
        assert entry.track.audio_features is not None
        assert entry.track.audio_features.tempo == 150.0


# --- randomness --------------------------------------------------------------------------


async def test_the_same_seed_gives_the_same_output():
    first = await run(SAME, rich_provider(), seed=4)
    second = await run(SAME, rich_provider(), seed=4)
    assert first.model_dump() == second.model_dump()


async def test_different_seeds_give_different_output():
    outputs = {tuple(track_ids(await run(SAME, rich_provider(), seed=s))) for s in range(8)}
    assert len(outputs) > 3


async def test_the_global_random_module_is_never_used(monkeypatch):
    def boom(*args, **kwargs):
        raise AssertionError("the global random module was used")

    for name in ("random", "choice", "choices", "sample", "randint", "randrange", "shuffle"):
        monkeypatch.setattr(random, name, boom)
    for intent in (SAME, DEEP, TWIST):
        assert (await run(intent, rich_provider())).side_b_tracks


# --- quotas over live candidates -----------------------------------------------------------


async def test_live_picks_follow_the_side_a_genre_proportions():
    rows = [
        *dataset(),
        drow("d1", artist="Dua Lipa", title="Levitating", tags=["pop"], energy=0.7, valence=0.8, tempo=103.0),
    ]
    two_genres = [
        playable(Source.DEEZER, "sa1", "Slipknot", "Psychosocial"),
        playable(Source.DEEZER, "sa2", "Dua Lipa", "Levitating"),
        playable(Source.DEEZER, "sa3", "Slipknot", "Duality"),
        playable(Source.DEEZER, "sa4", "Slipknot", "Snuff"),
    ]
    provider = rich_provider(
        artists={},
        charts={"metal": chart("m", 20), "pop": chart("p", 20)},
        trending={},
        itunes={},
    )
    response = await run(SAME, provider, rows=rows, side=two_genres, max_side_sec=2400)
    genres = Counter(
        "metal" if " metal " in f" {n} " else "pop" if " pop " in f" {n} " else "other"
        for n in notes(response)
    )
    assert genres["other"] == 0
    # Metal has 3 of the 4 Side A tracks (weight 0.75).
    assert genres["metal"] > genres["pop"] >= 2


# --- fallback triggers -------------------------------------------------------------------------


async def test_a_partial_live_fill_is_completed_by_the_catalog():
    # Five live tracks cover 1000 s, below 0.85 * 1800 = 1530 s.
    provider = FakeProvider(charts={"metal": chart("m", 5)})
    response = await run(SAME, provider)
    counts = mix(response)
    assert counts["live"] == 5 and counts["catalog"] >= 1
    assert response.fallback_reason is FallbackReason.TOO_FEW_LIVE
    assert total(response) <= 1800
    assert total(response) > 1000
    ids = track_ids(response)
    assert len(ids) == len(set(ids))


async def test_the_catalog_fill_respects_the_artist_caps_against_live_picks():
    # A live pick by "Metal A" leaves room for one more by that artist in Same
    # Vibe, and none in Deep Cut.
    live_track = dtrack("lv", "Metal A", "Live Metal A", rank=1)
    provider = FakeProvider(charts={"metal": [live_track]})
    for intent, cap in ((SAME, 2), (DEEP, 1)):
        rows = [*dataset(), drow("a2", artist="Metal A", title="Second Metal A", tags=["metal"])]
        response = await run(intent, provider, rows=rows)
        artists = Counter(e.track.artist for e in response.side_b_tracks)
        assert artists["Metal A"] <= cap


async def test_a_pool_that_fills_exactly_the_minimum_skips_the_catalog():
    # Eight 200 s tracks are 1600 s, at or above 1530 s.
    provider = FakeProvider(charts={"metal": chart("m", 8)})
    response = await run(SAME, provider)
    assert mix(response) == {"live": 8}
    assert response.fallback_reason is FallbackReason.NONE
    assert run.adapter.calls == 0  # type: ignore[attr-defined]


async def test_the_min_fill_setting_moves_the_threshold():
    provider = FakeProvider(charts={"metal": chart("m", 8)})
    strict = await run(SAME, provider, settings=make_settings(side_b_live_min_fill=1.0))
    assert strict.fallback_reason is FallbackReason.TOO_FEW_LIVE
    assert mix(strict)["catalog"] == 0 or total(strict) > 1600
    lax = await run(
        SAME, FakeProvider(charts={"metal": chart("m", 5)}),
        settings=make_settings(side_b_live_min_fill=0.5),
    )
    assert lax.fallback_reason is FallbackReason.NONE
    assert mix(lax) == {"live": 5}


async def test_an_empty_live_result_falls_back_to_the_catalog():
    response = await run(SAME, FakeProvider())
    assert mix(response) == {"catalog": len(response.side_b_tracks)}
    assert response.side_b_tracks
    assert response.fallback_reason is FallbackReason.TOO_FEW_LIVE


async def test_a_live_timeout_falls_back_fully_to_the_catalog():
    provider = rich_provider(delay=3.0)
    started = time.monotonic()
    response = await run(SAME, provider, settings=with_deadline(0.5))
    assert time.monotonic() - started < 2.0
    assert mix(response) == {"catalog": len(response.side_b_tracks)}
    assert response.side_b_tracks
    assert response.fallback_reason is FallbackReason.LIVE_TIMEOUT
    # The late lookups were cancelled, not left running.
    assert provider.cancelled > 0


async def test_per_lookup_timeouts_are_reported_as_a_timeout():
    provider = FakeProvider(fail={"timeout": 4})
    response = await run(SAME, provider)
    assert response.fallback_reason is FallbackReason.LIVE_TIMEOUT
    assert mix(response) == {"catalog": len(response.side_b_tracks)}


async def test_rate_limited_lookups_fall_back_and_are_reported():
    provider = FakeProvider(fail={"rate_limited": 3, "timeout": 1})
    response = await run(SAME, provider)
    assert response.fallback_reason is FallbackReason.LIVE_RATE_LIMITED
    assert mix(response) == {"catalog": len(response.side_b_tracks)}


async def test_failed_lookups_without_a_timeout_or_rate_limit_are_a_live_error():
    response = await run(SAME, FakeProvider(fail={"error": 2}))
    assert response.fallback_reason is FallbackReason.LIVE_ERROR
    assert response.side_b_tracks


async def test_failures_do_not_matter_when_live_still_fills_the_side():
    provider = rich_provider(fail={"rate_limited": 2})
    response = await run(SAME, provider)
    assert response.fallback_reason is FallbackReason.NONE


async def test_the_live_deadline_leaves_time_for_the_fallback():
    assert LIVE_DEADLINE_SHARE == 0.7
    settings = with_deadline(2.0)
    started = time.monotonic()
    response = await run(SAME, rich_provider(delay=5.0), settings=settings)
    elapsed = time.monotonic() - started
    # 1.4 s of live, then the catalog resolves (instantly here).
    assert 1.3 < elapsed < 2.5
    assert response.side_b_tracks


async def test_the_catalog_gets_the_time_live_did_not_use():
    # 12 candidates, 5 at a time, 0.3 s each: about 0.9 s. That is more than the
    # 0.6 s (30%) reserved for the fallback, but fits in the time live left over.
    adapter = CatalogAdapter(catalog_for(dataset()), delay=0.3)
    response = await run(SAME, FakeProvider(), settings=with_deadline(2.0), adapter=adapter)
    assert response.side_b_tracks and adapter.cancelled == 0
    assert adapter.calls == len(dataset()) - 1  # every candidate but the Side A row


# --- exceptions in the live path ---------------------------------------------------------------


LEAK = "Duality Slipknot https://cdn.example.com/live.mp3 secret-token"


def assert_one_clean_warning(caplog):
    warnings = [r for r in caplog.records if r.levelno >= logging.WARNING]
    assert len(warnings) == 1
    assert warnings[0].name == "app.recommender.resolve"
    assert warnings[0].getMessage().endswith("live_error=RuntimeError")
    assert warnings[0].exc_info is None
    for fragment in ("Duality", "Slipknot", "http", "cdn.example.com", "secret-token"):
        assert fragment not in caplog.text


@pytest.mark.parametrize("intent", [SAME, DEEP, TWIST])
async def test_an_exception_in_the_provider_gives_the_catalog_only_output(intent, caplog):
    caplog.set_level(logging.INFO)
    catalog_only = await run(intent, None)
    failing = await run(intent, rich_provider(error=RuntimeError(LEAK)))
    assert comparable(failing) == comparable(catalog_only)
    assert failing.fallback_reason is FallbackReason.LIVE_ERROR
    assert set(mix(failing)) == {"catalog"}
    assert_one_clean_warning(caplog)


@pytest.mark.parametrize("step", ["select_live", "build_pool", "explain_live"])
async def test_an_exception_in_any_live_step_gives_the_catalog_only_output(
    step, caplog, monkeypatch
):
    from app.recommender import resolve

    caplog.set_level(logging.INFO)
    catalog_only = await run(SAME, None)

    def broken(*args, **kwargs):
        raise RuntimeError(LEAK)

    monkeypatch.setattr(resolve, step, broken)
    response = await run(SAME, rich_provider())
    assert comparable(response) == comparable(catalog_only)
    assert response.fallback_reason is FallbackReason.LIVE_ERROR
    assert_one_clean_warning(caplog)


async def test_an_exception_while_building_the_notes_resolves_the_catalog_when_live_filled_the_side(
    caplog, monkeypatch
):
    from app.recommender import resolve

    def broken(*args, **kwargs):
        raise RuntimeError(LEAK)

    monkeypatch.setattr(resolve, "explain_live", broken)
    response = await run(SAME, rich_provider())
    assert run.adapter.calls > 0  # type: ignore[attr-defined]
    assert set(mix(response)) == {"catalog"}
    assert response.side_b_tracks


async def test_a_failure_with_no_live_track_in_a_catalog_only_run_still_raises(monkeypatch):
    from app.recommender import resolve

    def broken(*args, **kwargs):
        raise RuntimeError("catalog bug")

    monkeypatch.setattr(resolve, "explain_catalog", broken)
    with pytest.raises(RuntimeError):
        await run(SAME, None)


# --- live switched off -----------------------------------------------------------------------------


@pytest.mark.parametrize("intent", [SAME, DEEP, TWIST])
async def test_live_disabled_equals_the_catalog_only_output(intent):
    provider = rich_provider()
    off = await run(intent, provider, settings=make_settings(side_b_live_enabled=False))
    none = await run(intent, None)
    assert off.model_dump() == none.model_dump()
    assert provider.calls == []
    assert off.fallback_reason is FallbackReason.LIVE_DISABLED
    assert set(mix(off)) == {"catalog"}
    assert off.source_mix.model_dump() == {"live": 0, "catalog": len(off.side_b_tracks)}


async def test_catalog_only_output_is_deterministic():
    assert (await run(SAME, None, seed=1)).model_dump() == (await run(SAME, None, seed=2)).model_dump()


# --- exclusions -------------------------------------------------------------------------------------


async def test_excluded_ids_never_appear_on_the_live_path():
    first = await run(SAME, rich_provider(), seed=3)
    excluded = track_ids(first)[:4]
    second = await run(SAME, rich_provider(), seed=3, exclude=excluded)
    assert not set(excluded) & set(track_ids(second))
    assert second.side_b_tracks


async def test_excluded_ids_never_appear_on_the_catalog_path():
    off = make_settings(side_b_live_enabled=False)
    first = await run(SAME, None, settings=off)
    excluded = track_ids(first)[:2]
    second = await run(SAME, None, settings=off, exclude=excluded)
    assert not set(excluded) & set(track_ids(second))
    assert second.side_b_tracks


async def test_excluded_ids_apply_to_the_catalog_fill_after_a_partial_live_fill():
    provider = FakeProvider(charts={"metal": chart("m", 3)})
    baseline = await run(SAME, FakeProvider(charts={"metal": chart("m", 3)}))
    catalog_ids = [e.track.track_id for e in baseline.side_b_tracks if e.origin is Origin.CATALOG]
    assert catalog_ids
    response = await run(SAME, provider, exclude=[*catalog_ids, "dz_m0"])
    assert not set(catalog_ids) & set(track_ids(response))
    assert "dz_m0" not in track_ids(response)


async def test_excluding_everything_gives_an_empty_side():
    everything = [f"dz_{r.dataset_id}" for r in dataset()]
    response = await run(
        SAME, None, settings=make_settings(side_b_live_enabled=False), exclude=everything
    )
    assert response.side_b_tracks == []
    assert response.reason is not None and response.reason.value == "no_playable_matches"


# --- strict Deep Cut exclusion on the catalog path ------------------------------------------------


@pytest.mark.parametrize(
    "credit",
    ["Someone feat. Slipknot", "Slipknot & Someone", "Someone, Slipknot", "Someone x Slipknot"],
)
async def test_deep_cut_catalog_excludes_a_side_a_artist_anywhere_in_the_credit(credit):
    rows = [*dataset(), drow("c1", artist=credit, title="Collab", tags=["metal"], energy=0.9, valence=0.3)]
    response = await run(DEEP, None, rows=rows)
    assert "Collab" not in [e.track.title for e in response.side_b_tracks]
    assert response.side_b_tracks


async def test_same_vibe_catalog_may_still_use_a_collaboration():
    rows = [*dataset(), drow("c1", artist="Someone feat. Slipknot", title="Collab", tags=["metal"], energy=0.9, valence=0.3)]
    response = await run(SAME, None, rows=rows)
    assert "Collab" in [e.track.title for e in response.side_b_tracks]


# --- request cap and cache ------------------------------------------------------------------------


def catalog_transport(seen: list[httpx.Request]):
    search = load_fixture("deezer_artist_search.json")
    rel = load_fixture("deezer_related.json")
    top = load_fixture("deezer_artist_top.json")
    chart_payload = load_fixture("deezer_chart.json")
    audius = load_fixture("audius_search.json")
    itunes = load_fixture("itunes_search.json")

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        path = request.url.path
        if path == "/search/artist":
            return httpx.Response(200, json=search)
        if path.endswith("/related"):
            return httpx.Response(200, json=rel)
        if path.endswith("/top"):
            return httpx.Response(200, json=top)
        if path.startswith("/chart/"):
            return httpx.Response(200, json=chart_payload)
        if path == "/v1/tracks/trending":
            return httpx.Response(200, json=audius)
        if path == "/search":
            return httpx.Response(200, json=itunes)
        return httpx.Response(404, json={"error": "x"})

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def real_provider(client, data, cap=20, cache=None):
    return LiveDiscovery(
        client, 1.75, FeatureIndex.from_rows(data), max_requests=cap, cache=cache,
        audius_app_name="mixtape-resurrection",
    )


@pytest.mark.parametrize("cap", [8, 12, 20])
@pytest.mark.parametrize("seed", range(3))
async def test_the_real_provider_never_exceeds_the_request_cap(cap, seed):
    seen: list[httpx.Request] = []
    data = dataset()
    provider = real_provider(catalog_transport(seen), data, cap=cap)
    side = [playable(Source.DEEZER, f"sa{i}", "Slipknot", f"Side A Song {i}") for i in range(5)]
    response = await run(SAME, provider, rows=data, seed=seed, side=side,
                         settings=make_settings(side_b_live_artist_sample=5))
    assert 0 < len(seen) <= cap
    assert provider.requests_made == len(seen)
    assert response.reason is None


async def test_cache_hits_do_not_count_toward_the_cap():
    seen: list[httpx.Request] = []
    data = dataset()
    client = catalog_transport(seen)
    cache = LiveCache(600, 512)
    first = real_provider(client, data, cap=8, cache=cache)
    await run(SAME, first, rows=data, seed=5)
    assert 0 < first.requests_made <= 8
    seen.clear()
    second = real_provider(client, data, cap=8, cache=cache)
    await run(SAME, second, rows=data, seed=5)
    assert second.requests_made == 0 and seen == []
    assert second.cache_hits >= first.requests_made


async def test_a_warm_cache_leaves_the_cap_for_new_lookups():
    data = dataset()
    seen: list[httpx.Request] = []
    client = catalog_transport(seen)
    cache = LiveCache(600, 512)
    await run(SAME, real_provider(client, data, cap=8, cache=cache), rows=data, seed=5)
    seen.clear()
    # A different seed asks for some other lookups: they still fit in a full cap.
    provider = real_provider(client, data, cap=8, cache=cache)
    await run(SAME, provider, rows=data, seed=6)
    assert len(seen) == provider.requests_made <= 8
    assert provider.cache_hits > 0


# --- source_mix and fallback_reason in the contract -------------------------------------------------------------


@pytest.mark.parametrize("intent", [SAME, DEEP, TWIST])
@pytest.mark.parametrize(
    "make_provider",
    [
        lambda: rich_provider(),
        lambda: FakeProvider(charts={"metal": chart("m", 5)}),
        lambda: FakeProvider(),
        lambda: None,
    ],
    ids=["full", "partial", "empty", "none"],
)
async def test_source_mix_always_adds_up(intent, make_provider):
    response = await run(intent, make_provider())
    assert response.source_mix.live + response.source_mix.catalog == len(response.side_b_tracks)
    assert response.source_mix.live == mix(response)["live"]
    assert response.source_mix.catalog == mix(response)["catalog"]


def test_the_response_rejects_a_source_mix_that_does_not_add_up(small_side_a_entry):
    from test_recommend_side_b import pm

    with pytest.raises(ValueError):
        RecommendSideBResponse.model_validate(
            {
                "side_b_tracks": [small_side_a_entry],
                "profile_match": pm(exact=1),
                "source_mix": {"live": 0, "catalog": 0},
                "fallback_reason": "none",
            }
        )


@pytest.fixture
def small_side_a_entry():
    track = playable(Source.DEEZER, "z1", "Artist", "Title")
    return SideBEntry(track=track, explainability_note="x", origin=Origin.LIVE).model_dump(mode="json")


def test_origin_values_are_live_and_catalog(small_side_a_entry):
    assert {o.value for o in Origin} == {"live", "catalog"}
    with pytest.raises(ValueError):
        SideBEntry.model_validate({**small_side_a_entry, "origin": "discovery"})
    assert SideBEntry.model_validate({**small_side_a_entry, "origin": "catalog"}).origin is Origin.CATALOG


def test_fallback_reason_values():
    assert {r.value for r in FallbackReason} == {
        "none", "too_few_live", "live_timeout", "live_rate_limited", "live_error", "live_disabled",
    }


async def test_an_empty_result_has_a_zero_mix_and_a_fallback_reason():
    response = await run(SAME, rich_provider(), side=[playable(Source.DEEZER, "b", " ", " ")])
    assert response.side_b_tracks == [] and response.reason is not None
    assert response.source_mix.model_dump() == {"live": 0, "catalog": 0}
    assert response.fallback_reason is FallbackReason.NONE


async def test_no_candidates_and_no_live_track_gives_no_candidates():
    # Plot Twist from a Side A with a middle valence: no genre contrasts, and the
    # dataset has no row 0.3 away either.
    rows = [drow(f"r{i}", valence=0.5) for i in range(1, 4)]
    side = [playable(Source.DEEZER, "sa", "Mid", "Middle")]
    response = await run(TWIST, rich_provider(), rows=rows, side=side)
    assert response.reason is not None and response.reason.value == "no_candidates"
    assert response.fallback_reason is FallbackReason.TOO_FEW_LIVE


# --- notes -------------------------------------------------------------------------------------------------------


LIVE_NOTE = {
    SAME: re.compile(
        r"^Same Vibe: (more from \w[\w ]*|(\w[\w&-]* )?from an artist related to \w[\w ]*"
        r"|[\w&-]+ like your Side A) — mood (estimated( from (genre|the artist))?|from known features)\."
    ),
    DEEP: re.compile(
        r"^Deep Cut: a (lesser-heard )?([\w&-]+ )?track from an artist "
        r"(related to \w[\w ]*|not on your Side A)\."
    ),
    TWIST: re.compile(
        r"^Plot Twist: (jumps from [\w&-]+ to [\w&-]+ — keeps the energy but |stays in [\w&-]+ but "
        r"|keeps the energy but )flips the mood( \(estimated\))?\."
    ),
}


@pytest.mark.parametrize("intent", [SAME, DEEP, TWIST])
async def test_live_notes_follow_the_intent_templates(intent):
    response = await run(intent, rich_provider())
    assert response.side_b_tracks
    for entry in response.side_b_tracks:
        note = entry.explainability_note
        assert entry.origin is Origin.LIVE
        assert LIVE_NOTE[intent].match(note), note
        assert "Fresh pick" not in note
        assert "(from our mood catalog)" not in note
        assert "http" not in note.lower()
        assert not any(word in note.lower() for word in SOURCE_WORDS)


async def test_catalog_notes_end_with_the_catalog_suffix_and_keep_their_template():
    response = await run(SAME, None)
    for entry in response.side_b_tracks:
        assert entry.origin is Origin.CATALOG
        assert entry.explainability_note.startswith("Same Vibe: ")
        assert entry.explainability_note.endswith(" (from our mood catalog)")
        assert entry.explainability_note.count("(from our mood catalog)") == 1


async def test_a_partial_fill_has_live_and_catalog_notes():
    response = await run(SAME, FakeProvider(charts={"metal": chart("m", 5)}))
    for entry in response.side_b_tracks:
        has_suffix = entry.explainability_note.endswith("(from our mood catalog)")
        assert has_suffix == (entry.origin is Origin.CATALOG)


async def test_a_related_artist_note_names_the_side_a_artist():
    provider = rich_provider(charts={}, trending={}, itunes={}, tops={
        "1327": [dtrack(f"k{i}", f"Korn {i}", f"Korn Song {i}") for i in range(1, 9)],
        "935": [dtrack(f"p{i}", f"Pool {i}", f"Pool Song {i}") for i in range(1, 9)],
    })
    response = await run(SAME, provider)
    related_notes = [n for n in notes(response) if "related to" in n]
    assert related_notes
    assert all("related to Slipknot" in n for n in related_notes)
    assert any(n.startswith("Same Vibe: alternative from an artist related to Slipknot") or n.startswith("Same Vibe: metal from an artist related to Slipknot") for n in related_notes)


async def test_deep_cut_says_lesser_heard_only_below_the_pool_median():
    provider = FakeProvider(
        charts={
            "metal": [
                dtrack(f"c{i}", f"Chart Band {i}", f"Chart Song {i}", rank=rank)
                for i, rank in enumerate([10, 20, 30, 40, 5000, 6000, 7000, 8000, 9000, 10000])
            ]
        }
    )
    response = await run(DEEP, provider, settings=make_settings(side_b_live_min_fill=0.5))
    heard = {
        e.track.title: "lesser-heard" in e.explainability_note for e in response.side_b_tracks
    }
    ranks = {f"Chart Song {i}": r for i, r in enumerate([10, 20, 30, 40, 5000, 6000, 7000, 8000, 9000, 10000])}
    # The chart keeps ranks below its median (5500): 10, 20, 30, 40 and 5000.
    assert set(heard) == {f"Chart Song {i}" for i in range(5)}
    # The median of the kept pool is 30, so only 10 and 20 are lesser-heard.
    assert {title: ranks[title] < 30 for title in heard} == heard
    assert sum(heard.values()) == 2


async def test_deep_cut_does_not_say_lesser_heard_above_the_median():
    provider = FakeProvider(
        artists={"Slipknot": "117"},
        related={"117": [related("1327", "Korn")]},
        tops={"1327": [dtrack(f"k{i}", f"Band {i}", f"Song {i}", rank=r) for i, r in enumerate([1, 2, 3, 100, 200, 300])]},
    )
    response = await run(DEEP, provider, settings=make_settings(side_b_live_min_fill=0.5))
    flags = {e.track.title: "lesser-heard" in e.explainability_note for e in response.side_b_tracks if e.origin is Origin.LIVE}
    # Only one Korn-related track per artist, but each is its own artist here.
    for title, flag in flags.items():
        rank = {f"Song {i}": r for i, r in enumerate([1, 2, 3, 100, 200, 300])}[title]
        assert flag == (rank < 51), (title, rank)


async def test_plot_twist_note_names_both_genres():
    response = await run(TWIST, rich_provider())
    assert any(
        n.startswith("Plot Twist: jumps from metal to latin") or n.startswith("Plot Twist: jumps from metal to reggae")
        for n in notes(response)
    )


async def test_notes_are_rebuilt_on_the_final_smoothed_order():
    response = await run(SAME, rich_provider())
    transitions = []
    for entry in response.side_b_tracks:
        match = re.search(
            r"Smooth transition from (\d+) to (\d+) BPM( \(estimated\))?\.",
            entry.explainability_note,
        )
        transitions.append(match)
    # The first track has no previous track on the tape.
    assert transitions[0] is None
    assert any(transitions)
    for match in filter(None, transitions):
        assert tempo_gap(float(match.group(1)), float(match.group(2))) <= SMOOTH_TRANSITION_BPM
        # Live tempos are estimates, so every live transition says so.
        assert match.group(3) == " (estimated)"
    # A track's "to" tempo is the next track's "from" tempo.
    for here, there in zip(transitions, transitions[1:]):
        if here and there:
            assert here.group(2) == there.group(1)


async def test_a_measured_audius_bpm_is_not_marked_estimated_in_transitions():
    tracks = [
        dtrack(f"b{i}", f"Indie {i}", f"Beat {i}", rank=i, source=Source.AUDIUS,
               tags=["Metal"], bpm=136 + i)
        for i in range(1, 10)
    ]
    response = await run(SAME, FakeProvider(trending={"metal": tracks}))
    assert mix(response) == {"live": len(response.side_b_tracks)}
    transitions = [
        re.search(r"Smooth transition from (\d+) to (\d+) BPM( \(estimated\))?\.", n)
        for n in notes(response)
    ]
    found = [m for m in transitions if m]
    assert found
    assert all(m.group(3) is None for m in found)


async def test_a_bpmless_audius_track_keeps_the_estimated_transition_note():
    tracks = [
        dtrack(f"n{i}", f"Indie {i}", f"Beat {i}", rank=i, source=Source.AUDIUS, tags=["Metal"])
        for i in range(1, 10)
    ]
    response = await run(SAME, FakeProvider(trending={"metal": tracks}))
    found = [
        m
        for n in notes(response)
        if (m := re.search(r"Smooth transition from (\d+) to (\d+) BPM( \(estimated\))?\.", n))
    ]
    assert found and all(m.group(3) == " (estimated)" for m in found)


# --- Plot Twist from a mid-valence profile ------------------------------------------------------------------


def mid_rows():
    return [
        drow("mid", artist="Mid Artist", title="Middle Song", tags=["pop"], valence=0.54, energy=0.6, tempo=120.0),
        # Catalog contrast: valence 0.88 is 0.34 above the profile.
        *[
            drow(f"hh{i}", artist=f"Joyful {i}", tags=["latin"], energy=0.7, valence=0.88, tempo=110.0 + i)
            for i in range(1, 9)
        ],
    ]


def mid_side():
    return [playable(Source.DEEZER, "sm1", "Mid Artist", "Middle Song")]


class FirstGenreRandom(random.Random):
    """A seeded RNG whose Plot Twist tie-break and genre count are fixed."""

    def __init__(self, genre: str) -> None:
        super().__init__(0)
        self.genre = genre

    def randint(self, a, b):  # type: ignore[override]
        return 1

    def choice(self, seq):  # type: ignore[override]
        return self.genre if self.genre in seq else seq[0]


async def run_mid(provider, genre="metal"):
    rows = mid_rows()
    return await build_side_b(
        mid_side(),
        Intent.PLOT_TWIST,
        1800,
        vector_index=VectorIndex.from_rows(rows),
        feature_index=FeatureIndex.from_rows(rows),
        adapters=[CatalogAdapter(catalog_for(rows))],
        client=None,
        settings=make_settings(),
        live=provider,
        rng=FirstGenreRandom(genre),
    )


def aggressive_metal(n: int, start: int = 0):
    return [
        dtrack(f"mm{start + i}", f"Indie {start + i}", f"Heavy {start + i}", rank=i,
               source=Source.AUDIUS, tags=["Metal", "Aggressive"], bpm=120)
        for i in range(n)
    ]


async def test_a_mid_valence_plot_twist_uses_live_tracks_and_the_catalog_fills_the_rest():
    provider = FakeProvider(trending={"metal": aggressive_metal(4)})
    response = await run_mid(provider)
    counts = mix(response)
    assert counts["live"] == 4 and counts["catalog"] >= 1
    assert response.fallback_reason is FallbackReason.TOO_FEW_LIVE
    live = [e for e in response.side_b_tracks if e.origin is Origin.LIVE]
    assert {e.track.source for e in live} == {Source.AUDIUS}


async def test_a_mid_valence_plot_twist_with_no_contrasting_track_is_all_catalog():
    provider = FakeProvider(
        charts={"metal": chart("m", 10)},
        trending={"metal": chart("am", 10, 5, Source.AUDIUS)},
    )
    response = await run_mid(provider)
    assert response.side_b_tracks
    assert mix(response) == {"catalog": len(response.side_b_tracks)}
    assert response.fallback_reason is FallbackReason.TOO_FEW_LIVE


# --- logging --------------------------------------------------------------------------------------------------


async def test_the_info_line_has_counts_only(caplog):
    caplog.set_level(logging.DEBUG)
    await run(SAME, rich_provider())
    (match,) = side_b_lines(caplog)
    assert match.group(16) == "enabled"
    assert match.group(20) == "none"
    for fragment in (
        "Duality", "Slipknot", "Korn", "Psychosocial", "Own One", "M Song", "http",
        "cdn.example.com", "117", "Fresh pick", "from an artist related",
    ):
        assert fragment not in caplog.text, fragment


async def test_the_info_line_reports_counts_for_a_partial_fill(caplog):
    caplog.set_level(logging.INFO)
    provider = FakeProvider(charts={"metal": chart("m", 5)})
    response = await run(SAME, provider)
    (match,) = side_b_lines(caplog)
    live, catalog = mix(response)["live"], mix(response)["catalog"]
    assert (match.group(16), match.group(17), match.group(18)) == ("enabled", "5", str(live))
    assert (match.group(19), match.group(20)) == (str(catalog), "too_few_live")
    assert (match.group(21), match.group(22)) == ("0", str(provider.requests_made))


async def test_the_info_line_for_a_catalog_only_run(caplog):
    caplog.set_level(logging.INFO)
    await run(SAME, None)
    (match,) = side_b_lines(caplog)
    assert match.group(16, 17, 18, 20, 21, 22) == ("disabled", "0", "0", "live_disabled", "0", "0")


def test_the_info_line_pattern_matches_the_documented_format():
    line = (
        "side b: intent=SAME_VIBE side_a=1 exact=1 estimated=0 (artist=0 genre=0 default=0) "
        "ignored=0 reason=none fitted=9 genres=metal:1.00 same=0 related=0 other=0 quota=none "
        "live=enabled pool=40 live_fitted=9 catalog_fitted=0 fallback=none cache_hits=3 "
        "live_requests=12 catalog=available languages=en,es lang_in=7 lang_unknown=2 lang_out=0"
    )
    assert SIDE_B_LINE.match(line)


async def test_lookup_failures_log_only_the_error_class(caplog):
    caplog.set_level(logging.DEBUG)
    await run(SAME, rich_provider(error=RuntimeError("secret-token-in-url")))
    assert "secret-token" not in caplog.text
    assert "RuntimeError" in caplog.text


# --- endpoint ---------------------------------------------------------------------------------------------------


@pytest.fixture
def endpoint():
    def factory(client, rows, settings=None, adapters=None):
        app.dependency_overrides[get_settings] = lambda: settings or make_settings()
        app.dependency_overrides[get_http_client] = lambda: client
        app.dependency_overrides[get_adapters] = lambda: adapters or [CatalogAdapter(catalog_for(rows))]
        app.dependency_overrides[get_feature_index] = lambda: FeatureIndex.from_rows(rows)
        app.dependency_overrides[get_vector_index] = lambda: VectorIndex.from_rows(rows)
        return TestClient(app)

    yield factory
    app.dependency_overrides.clear()


def test_the_endpoint_returns_origin_source_mix_and_fallback(endpoint):
    seen: list[httpx.Request] = []
    client = endpoint(catalog_transport(seen), dataset())
    response = client.post("/recommend-side-b", json=payload(side_a(), SAME))
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {
        "side_b_tracks", "reason", "profile_match", "source_mix", "fallback_reason",
        "language_mix", "language_fallback",
    }
    counts = Counter(e["origin"] for e in body["side_b_tracks"])
    assert body["source_mix"] == {"live": counts["live"], "catalog": counts["catalog"]}
    assert set(counts) <= {"live", "catalog"}
    assert 0 < len(seen) <= 20


def test_the_endpoint_with_live_disabled_never_calls_the_catalogs(endpoint):
    seen: list[httpx.Request] = []
    client = endpoint(catalog_transport(seen), dataset(), make_settings(side_b_live_enabled=False))
    response = client.post("/recommend-side-b", json=payload(side_a(), SAME))
    assert response.status_code == 200
    assert seen == []
    body = response.json()
    assert {e["origin"] for e in body["side_b_tracks"]} == {"catalog"}
    assert body["fallback_reason"] == "live_disabled"


def test_the_endpoint_uses_the_request_cap_and_the_shared_cache(endpoint, caplog):
    caplog.set_level(logging.INFO)
    seen: list[httpx.Request] = []
    client = endpoint(
        catalog_transport(seen), dataset(),
        make_settings(side_b_live_request_cap=8, side_b_live_artist_sample=1),
    )
    for _ in range(2):
        assert client.post("/recommend-side-b", json=payload(side_a(), SAME)).status_code == 200
    first, second = side_b_lines(caplog)
    assert int(first.group(22)) <= 8 and int(second.group(22)) <= 8
    assert int(first.group(21)) == 0
    # The second request reuses lookups the first one made.
    assert int(second.group(21)) > 0
    assert len(seen) == int(first.group(22)) + int(second.group(22))


def test_the_endpoint_answers_when_every_catalog_fails(endpoint):
    def broken(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={})

    client = endpoint(httpx.AsyncClient(transport=httpx.MockTransport(broken)), dataset())
    response = client.post("/recommend-side-b", json=payload(side_a(), SAME))
    assert response.status_code == 200
    body = response.json()
    assert {e["origin"] for e in body["side_b_tracks"]} == {"catalog"}
    assert body["fallback_reason"] == "live_error"


def test_the_endpoint_answers_429_with_a_rate_limited_fallback(endpoint):
    def limited(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={})

    client = endpoint(httpx.AsyncClient(transport=httpx.MockTransport(limited)), dataset())
    response = client.post("/recommend-side-b", json=payload(side_a(), SAME))
    assert response.status_code == 200
    assert response.json()["fallback_reason"] == "live_rate_limited"


# --- exclude_track_ids validation --------------------------------------------------------------------------------


def test_exclude_track_ids_is_optional(endpoint):
    client = endpoint(None, dataset())
    assert "exclude_track_ids" not in payload(side_a())
    assert client.post("/recommend-side-b", json=payload(side_a())).status_code == 200


def test_exclude_track_ids_are_honoured_through_the_endpoint(endpoint):
    client = endpoint(None, dataset())
    first = client.post("/recommend-side-b", json=payload(side_a())).json()
    excluded = [e["track"]["track_id"] for e in first["side_b_tracks"][:2]]
    body = {**payload(side_a()), "exclude_track_ids": excluded}
    second = client.post("/recommend-side-b", json=body).json()
    assert not set(excluded) & {e["track"]["track_id"] for e in second["side_b_tracks"]}


@pytest.mark.parametrize("count,status", [(0, 200), (300, 200), (301, 422)])
def test_exclude_track_ids_length_bounds(endpoint, count, status):
    client = endpoint(None, dataset())
    ids = [f"dz_{i}" for i in range(count)]
    body = {**payload(side_a()), "exclude_track_ids": ids}
    assert client.post("/recommend-side-b", json=body).status_code == status


@pytest.mark.parametrize("bad", ["", "zz_1", "dz_", "dz 1", "dz_1;", "../x", 5, None])
def test_exclude_track_ids_must_match_the_track_id_pattern(endpoint, bad):
    client = endpoint(None, dataset())
    body = {**payload(side_a()), "exclude_track_ids": ["dz_1", bad]}
    assert client.post("/recommend-side-b", json=body).status_code == 422


def test_exclude_track_ids_must_be_a_list(endpoint):
    client = endpoint(None, dataset())
    body = {**payload(side_a()), "exclude_track_ids": "dz_1"}
    assert client.post("/recommend-side-b", json=body).status_code == 422
