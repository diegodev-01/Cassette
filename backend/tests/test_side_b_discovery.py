"""Side B with discovery picks: blending, fitting, failure handling, logging."""

import logging
import random
import time
from collections import Counter

import httpx
import pytest
from discovery_helpers import FakeProvider, ScriptedRandom, dtrack, related
from fastapi.testclient import TestClient
from helpers import json_response, load_fixture, make_settings, routed_client
from pydantic import ValidationError
from test_discovery_pool import metal_provider, rows as metal_dataset, slipknot_side_a
from test_engine import drow, features, track
from test_recommend_side_b import (
    SIDE_B_LINE,
    SMALL_TEMPOS,
    CatalogAdapter,
    catalog_for,
    payload,
    side_b_lines,
    small_catalog,
    with_deadline,
)

from app.aggregator.dedup import dedup_key
from app.config import get_settings
from app.dataset import FeatureIndex
from app.main import app
from app.models.side_b import SideBEntry
from app.models.track import Source
from app.recommender import VectorIndex
from app.recommender.discovery import DeezerDiscovery
from app.recommender.models import Intent, Origin
from app.recommender.resolve import build_side_b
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


async def run(
    side_a,
    intent,
    dataset,
    provider,
    rng=None,
    settings=None,
    max_side_sec=1800,
    catalog=None,
):
    return await build_side_b(
        side_a,
        Intent(intent),
        max_side_sec,
        vector_index=VectorIndex.from_rows(dataset),
        feature_index=FeatureIndex.from_rows(dataset),
        adapters=[CatalogAdapter(catalog if catalog is not None else catalog_for(dataset))],
        client=None,
        settings=settings or make_settings(),
        discovery=provider,
        rng=rng,
    )


def origins(response) -> Counter:
    return Counter(e.origin.value for e in response.side_b_tracks)


def titles_of(response, origin=None) -> list[str]:
    return [
        e.track.title
        for e in response.side_b_tracks
        if origin is None or e.origin.value == origin
    ]


def total_duration(response) -> int:
    return sum(e.track.duration_sec for e in response.side_b_tracks)


@pytest.fixture(scope="module")
def small_dataset():
    return [drow(i, tempo=t) for i, t in SMALL_TEMPOS.items()]


@pytest.fixture
def small_side_a():
    return [track("Nobody", "Side A Song", features(0.5, 0.5, 130.0))]


def small_provider(**overrides) -> FakeProvider:
    config = dict(
        artists={"Nobody": "1"},
        tops={"1": [dtrack("d1", "Nobody", "Fresh Song")]},
    )
    config.update(overrides)
    return FakeProvider(**config)


# --- disabled and failing discovery give today's output -----------------------------


async def test_disabled_discovery_is_exactly_todays_output(small_dataset, small_side_a):
    today = await run(small_side_a, SAME, small_dataset, None)
    provider = small_provider()
    disabled = await run(
        small_side_a,
        SAME,
        small_dataset,
        provider,
        rng=ScriptedRandom(),
        settings=make_settings(side_b_discovery_enabled=False),
    )
    assert disabled.model_dump() == today.model_dump()
    assert provider.calls == []
    assert origins(today) == {"catalog": 5}


@pytest.mark.parametrize("intent", [SAME, DEEP, TWIST])
async def test_disabled_discovery_for_every_intent_matches_no_provider(intent):
    data = metal_dataset()
    side_a = slipknot_side_a()
    today = await run(side_a, intent, data, None)
    off = await run(
        side_a, intent, data, metal_provider(),
        settings=make_settings(side_b_discovery_enabled=False),
    )
    assert off.model_dump() == today.model_dump()


async def test_a_zero_share_adds_nothing(small_dataset, small_side_a):
    today = await run(small_side_a, SAME, small_dataset, None)
    response = await run(
        small_side_a, SAME, small_dataset, small_provider(),
        rng=ScriptedRandom(), settings=make_settings(side_b_discovery_max_share=0.0),
    )
    assert response.model_dump() == today.model_dump()


async def test_a_zero_share_makes_no_lookups(caplog, small_dataset, small_side_a):
    caplog.set_level(logging.INFO)
    provider = small_provider()
    await run(
        small_side_a, SAME, small_dataset, provider,
        rng=ScriptedRandom(), settings=make_settings(side_b_discovery_max_share=0.0),
    )
    assert provider.calls == []
    (line,) = side_b_lines(caplog)
    assert line.groups()[-5:] == ("disabled", "0", "0", "0", "false")


def test_endpoint_with_a_zero_share_makes_no_requests(endpoint):
    seen: list[httpx.Request] = []
    client = endpoint(
        deezer_transport(seen), metal_dataset(), make_settings(side_b_discovery_max_share=0.0)
    )
    response = client.post("/recommend-side-b", json=payload(slipknot_side_a(), SAME))
    assert response.status_code == 200
    assert seen == []
    assert {e["origin"] for e in response.json()["side_b_tracks"]} == {"catalog"}


BLEND_STEPS = ("select_picks", "fit_blend", "explain_discovery")
LEAKY_MESSAGE = "Duality Slipknot https://cdn.example.com/discovery.mp3 secret-token"


def fail_step(monkeypatch, step: str) -> None:
    from app.recommender import resolve

    def broken(*args, **kwargs):
        raise RuntimeError(LEAKY_MESSAGE)

    monkeypatch.setattr(resolve, step, broken)


def assert_one_clean_warning(caplog) -> None:
    warnings = [r for r in caplog.records if r.levelno >= logging.WARNING]
    assert len(warnings) == 1
    assert warnings[0].name == "app.recommender.resolve"
    assert warnings[0].getMessage().endswith("discovery_error=RuntimeError")
    assert warnings[0].exc_info is None
    for fragment in ("Duality", "Slipknot", "Korn", "http", "cdn.example.com", "secret-token"):
        assert fragment not in caplog.text


@pytest.mark.parametrize("step", BLEND_STEPS)
@pytest.mark.parametrize("intent", [SAME, DEEP])
async def test_a_failing_blend_step_gives_the_discovery_disabled_output(
    step, intent, caplog, monkeypatch
):
    caplog.set_level(logging.INFO)
    data = metal_dataset()
    disabled = await run(
        slipknot_side_a(), intent, data, metal_provider(),
        settings=make_settings(side_b_discovery_enabled=False),
    )
    # Unbroken, the same request blends discovery picks in.
    blended = await run(
        slipknot_side_a(), intent, data, metal_provider(),
        rng=ScriptedRandom(ints=(2, 3)),
        settings=make_settings(side_b_discovery_max_share=0.5),
    )
    assert origins(blended)["discovery"] >= 1
    caplog.clear()
    fail_step(monkeypatch, step)
    response = await run(
        slipknot_side_a(), intent, data, metal_provider(),
        rng=ScriptedRandom(ints=(2, 3)),
        settings=make_settings(side_b_discovery_max_share=0.5),
    )
    assert response.model_dump() == disabled.model_dump()
    assert origins(response) == {"catalog": len(response.side_b_tracks)}
    assert_one_clean_warning(caplog)
    (line,) = side_b_lines(caplog)
    assert line.group(10) == str(len(response.side_b_tracks))
    state, pool_size, picked, fitted, timed_out = line.groups()[-5:]
    assert (state, picked, fitted, timed_out) == ("enabled", "0", "0", "false")
    assert int(pool_size) > 0


@pytest.mark.parametrize("step", BLEND_STEPS)
def test_endpoint_stays_200_when_a_blend_step_fails(step, endpoint, caplog, monkeypatch):
    caplog.set_level(logging.INFO)
    data = metal_dataset()
    disabled = endpoint(
        deezer_transport([]), data, make_settings(side_b_discovery_enabled=False)
    ).post("/recommend-side-b", json=payload(slipknot_side_a(), SAME))
    assert disabled.status_code == 200
    caplog.clear()
    fail_step(monkeypatch, step)
    response = endpoint(deezer_transport([]), data).post(
        "/recommend-side-b", json=payload(slipknot_side_a(), SAME)
    )
    assert response.status_code == 200
    assert response.json() == disabled.json()
    assert_one_clean_warning(caplog)


async def test_a_failing_provider_gives_todays_output(caplog, small_dataset, small_side_a):
    caplog.set_level(logging.INFO)
    today = await run(small_side_a, SAME, small_dataset, None)
    caplog.clear()
    response = await run(
        small_side_a, SAME, small_dataset, small_provider(error=RuntimeError("boom")),
        rng=ScriptedRandom(),
    )
    assert response.model_dump() == today.model_dump()
    (line,) = side_b_lines(caplog)
    assert line.groups()[-5:] == ("enabled", "0", "0", "0", "false")


async def test_a_timed_out_provider_gives_todays_output_and_is_cancelled(
    caplog, small_dataset, small_side_a
):
    caplog.set_level(logging.INFO)
    today = await run(small_side_a, SAME, small_dataset, None)
    caplog.clear()
    provider = small_provider(delay=5.0)
    started = time.monotonic()
    response = await run(
        small_side_a, SAME, small_dataset, provider,
        rng=ScriptedRandom(), settings=with_deadline(0.3),
    )
    assert time.monotonic() - started < 2.0
    assert response.model_dump() == today.model_dump()
    assert provider.cancelled >= 1
    (line,) = side_b_lines(caplog)
    assert line.groups()[-5:] == ("enabled", "0", "0", "0", "true")


async def test_a_side_a_artist_the_catalog_does_not_know_gives_todays_output(
    small_dataset, small_side_a
):
    today = await run(small_side_a, SAME, small_dataset, None)
    response = await run(
        small_side_a, SAME, small_dataset, small_provider(artists={}), rng=ScriptedRandom()
    )
    assert response.model_dump() == today.model_dump()


async def test_with_no_playable_dataset_candidates_discovery_still_adds_one_pick(small_dataset):
    # T is 0, so D = randint(1, max(1, floor(0 * share))) = 1.
    provider = small_provider()
    side_a = [track("Nobody", "Side A Song", features(0.5, 0.5, 130.0))]
    response = await run(side_a, SAME, small_dataset, provider, catalog={})
    assert response.reason is None
    assert titles_of(response) == ["Fresh Song"]
    assert origins(response) == {"discovery": 1}


async def test_without_any_engine_candidate_discovery_does_not_run(small_dataset):
    # Plot Twist needs rows 0.3 away in valence: the small dataset (all 0.5) has none.
    provider = FakeProvider(charts={"latin": [dtrack("c1", "Chart Artist", "Hit One")]})
    side_a = [track("Nobody", "Side A Song", features(0.5, 0.5, 130.0))]
    response = await run(side_a, TWIST, small_dataset, provider)
    assert response.reason == "no_candidates"
    assert provider.calls == []


# --- the blend ------------------------------------------------------------------------------


async def test_discovery_picks_are_blended_into_the_mix(caplog):
    caplog.set_level(logging.INFO)
    data = metal_dataset()
    response = await run(
        slipknot_side_a(), SAME, data, metal_provider(),
        rng=ScriptedRandom(ints=(2, 3)),
        settings=make_settings(side_b_discovery_max_share=0.5),
    )
    assert response.reason is None
    assert origins(response) == {"catalog": 6, "discovery": 3}
    assert titles_of(response, "discovery").__len__() == 3
    assert sorted(titles_of(response, "discovery")) == ["Before I Forget", "Blind", "Duality"]
    assert total_duration(response) == 1800
    ids = [e.track.track_id for e in response.side_b_tracks]
    assert len(set(ids)) == len(ids)
    keys = [dedup_key(e.track.artist, e.track.title) for e in response.side_b_tracks]
    assert len(set(keys)) == len(keys)
    for entry in response.side_b_tracks:
        if entry.origin is Origin.DISCOVERY:
            assert entry.explainability_note.startswith("Fresh pick: ")
            assert entry.track.source_badge == "via Deezer"
            assert entry.track.track_id.startswith("dz_")
        else:
            assert not entry.explainability_note.startswith("Fresh pick")
    (line,) = side_b_lines(caplog)
    assert line.groups()[-5:] == ("enabled", "7", "3", "3", "false")
    assert line.group(10) == "9"  # fitted counts both groups


async def test_notes_follow_the_final_order_and_mark_estimated_transitions():
    data = metal_dataset()
    response = await run(
        slipknot_side_a(), SAME, data, metal_provider(),
        rng=ScriptedRandom(ints=(2, 3)),
        settings=make_settings(side_b_discovery_max_share=0.5),
    )
    tempo = {f"Title m{i}": 130.0 + 2 * (i - 1) for i in range(1, 6)}
    tempo.update({"Freak on a Leash": 120.0, "Duality": 140.0, "Before I Forget": 140.0, "Blind": 120.0})
    fresh = {"Duality", "Before I Forget", "Blind"}
    previous = None
    smooth_seen = estimated_seen = 0
    for entry in response.side_b_tracks:
        title = entry.track.title
        note = entry.explainability_note
        if previous is not None and tempo_gap(tempo[previous], tempo[title]) <= SMOOTH_TRANSITION_BPM:
            assert "Smooth transition" in note
            smooth_seen += 1
            involves_estimate = previous in fresh or title in fresh
            assert note.endswith("(estimated).") == involves_estimate
            estimated_seen += involves_estimate
        else:
            assert "Smooth transition" not in note
        previous = title
    assert smooth_seen and estimated_seen


async def test_discovery_picks_are_reserved_before_the_dataset_fills_the_rest(
    small_dataset, small_side_a
):
    # 800 s hold four 200 s tracks. Without discovery: r1, r2, r4, r3.
    today = await run(small_side_a, SAME, small_dataset, None, max_side_sec=800)
    assert sorted(titles_of(today)) == ["Title r1", "Title r2", "Title r3", "Title r4"]
    response = await run(
        small_side_a, SAME, small_dataset, small_provider(),
        rng=ScriptedRandom(), max_side_sec=800,
    )
    # The pick is reserved first, so the last dataset candidate (r3) is the one that goes.
    assert sorted(titles_of(response, "catalog")) == ["Title r1", "Title r2", "Title r4"]
    assert titles_of(response, "discovery") == ["Fresh Song"]
    assert total_duration(response) == 800


async def test_a_pick_that_does_not_fit_is_skipped_and_the_dataset_is_unchanged(
    caplog, small_dataset, small_side_a
):
    caplog.set_level(logging.INFO)
    today = await run(small_side_a, SAME, small_dataset, None, max_side_sec=800)
    caplog.clear()
    provider = small_provider(tops={"1": [dtrack("d1", "Nobody", "Too Long", duration=900)]})
    response = await run(
        small_side_a, SAME, small_dataset, provider, rng=ScriptedRandom(), max_side_sec=800
    )
    assert response.model_dump() == today.model_dump()
    (line,) = side_b_lines(caplog)
    assert line.groups()[-5:] == ("enabled", "1", "1", "0", "false")


async def test_picks_are_deduped_against_the_dataset_candidates(small_dataset, small_side_a):
    # The same song as dataset row r1, under a Deezer ID. It is reserved first,
    # so the dataset's copy is dropped and the song appears once.
    twin = dtrack("d9", "Artist r1", "Title r1")
    provider = small_provider(tops={"1": [twin]})
    response = await run(
        small_side_a, SAME, small_dataset, provider, rng=ScriptedRandom(), max_side_sec=800
    )
    keys = [dedup_key(e.track.artist, e.track.title) for e in response.side_b_tracks]
    assert len(keys) == len(set(keys)) == 4
    (entry,) = [e for e in response.side_b_tracks if e.track.title == "Title r1"]
    assert entry.origin is Origin.DISCOVERY


async def test_picks_never_repeat_a_side_a_song(caplog, small_dataset, small_side_a):
    caplog.set_level(logging.INFO)
    provider = small_provider(
        tops={"1": [dtrack("d7", "Nobody", "Side A Song (Remastered 2011)")]}
    )
    response = await run(small_side_a, SAME, small_dataset, provider, rng=ScriptedRandom())
    assert "Side A Song" not in " ".join(titles_of(response))
    assert origins(response) == {"catalog": 5}
    (line,) = side_b_lines(caplog)
    assert line.groups()[-5:] == ("enabled", "0", "0", "0", "false")


async def test_the_dataset_candidate_of_a_discovery_artist_respects_the_artist_cap(small_dataset, small_side_a):
    # Deep Cut allows one track per artist: a discovery pick by "Artist r1"
    # pushes the dataset's own "Artist r1" track out.
    provider = small_provider(
        related={"1": [related("5", "Artist r1")]},
        tops={"5": [dtrack("d5", "Artist r1", "A Different Song")]},
    )
    side_a = [track("Nobody", "Side A Song", features(0.5, 0.5, 130.0))]
    response = await run(side_a, DEEP, small_dataset, provider, rng=ScriptedRandom())
    artists = Counter(e.track.artist for e in response.side_b_tracks)
    assert artists["Artist r1"] == 1
    assert titles_of(response, "discovery") == ["A Different Song"]


# --- intents ---------------------------------------------------------------------------------------


async def test_deep_cut_discovery_has_no_side_a_artist():
    data = metal_dataset()
    response = await run(
        slipknot_side_a(), DEEP, data, metal_provider(),
        rng=ScriptedRandom(ints=(2, 3)),
        settings=make_settings(side_b_discovery_max_share=0.5),
    )
    assert origins(response)["discovery"] >= 1
    assert all(e.track.artist != "Slipknot" for e in response.side_b_tracks)
    for entry in response.side_b_tracks:
        if entry.origin is Origin.DISCOVERY:
            assert entry.explainability_note.startswith(
                "Fresh pick: a "
            ) and "track from an artist related to Slipknot, found outside our mood catalog." in entry.explainability_note


async def test_plot_twist_discovery_uses_the_contrast_genre_chart():
    data = [*metal_dataset(), drow("p1", artist="Pop Star", tags=["pop"], energy=0.9, valence=0.85, tempo=138.0)]
    provider = FakeProvider(charts={"latin": [dtrack("c1", "Chart Artist", "Hit One"), dtrack("c2", "Other Artist", "Hit Two")]})
    response = await run(
        slipknot_side_a(), TWIST, data, provider, rng=ScriptedRandom(),
        settings=make_settings(side_b_discovery_max_share=0.5),
    )
    assert provider.calls == [("chart", "latin")]
    discovery = [e for e in response.side_b_tracks if e.origin is Origin.DISCOVERY]
    assert discovery
    for entry in discovery:
        assert entry.explainability_note.startswith(
            "Fresh pick: a latin chart track to flip the mood (mood estimated from genre), "
            "found outside our mood catalog."
        )
    assert [e.track.title for e in response.side_b_tracks if e.origin is Origin.CATALOG] == ["Title p1"]


# --- randomness --------------------------------------------------------------------------------------


def rich_provider() -> FakeProvider:
    band_count = 10
    provider = FakeProvider(
        artists={"Slipknot": "117"},
        related={"117": [related(str(500 + i), f"Band {i}") for i in range(band_count)]},
        tops={"117": [dtrack(f"s{i}", "Slipknot", f"Own {i}") for i in range(6)]},
    )
    for i in range(band_count):
        provider.tops[str(500 + i)] = [
            dtrack(f"b{i}{j}", f"Band {i}", f"Band {i} Song {j}", rank=1000 * (i + 1) + j)
            for j in range(3)
        ]
    return provider


async def discovery_selection(seed: int, intent: str = SAME) -> tuple[str, ...]:
    response = await run(
        slipknot_side_a(), intent, metal_dataset(), rich_provider(),
        rng=random.Random(seed), settings=make_settings(side_b_discovery_max_share=0.5),
    )
    return tuple(sorted(titles_of(response, "discovery")))


@pytest.mark.parametrize("intent", [SAME, DEEP])
async def test_the_same_seed_gives_the_same_output_and_other_seeds_differ(intent):
    outcomes = {}
    for seed in range(8):
        first = await discovery_selection(seed, intent)
        assert first == await discovery_selection(seed, intent)
        assert first
        outcomes[seed] = first
    assert len(set(outcomes.values())) > 1


async def test_no_global_random_function_is_used(monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("global random used")

    for name in ("random", "randint", "randrange", "choice", "choices", "sample", "shuffle", "uniform"):
        monkeypatch.setattr(random, name, forbidden)
    for intent in (SAME, DEEP):
        assert await discovery_selection(3, intent)


async def test_production_seeds_the_rng_from_secrets(monkeypatch, small_dataset, small_side_a):
    from app.recommender import resolve

    seeds = []

    class FakeSecrets:
        @staticmethod
        def randbits(bits):
            seeds.append(bits)
            return 12345

    monkeypatch.setattr(resolve, "secrets", FakeSecrets)
    await run(small_side_a, SAME, small_dataset, small_provider())
    assert seeds == [64]


# --- settings --------------------------------------------------------------------------------------------


def test_discovery_settings_defaults_and_bounds():
    settings = make_settings()
    assert settings.side_b_discovery_enabled is True
    assert settings.side_b_discovery_max_share == 0.3
    assert settings.side_b_discovery_artist_sample == 3
    for share in (0.0, 0.5):
        assert make_settings(side_b_discovery_max_share=share).side_b_discovery_max_share == share
    for bad_share in (-0.01, 0.51):
        with pytest.raises(ValidationError):
            make_settings(side_b_discovery_max_share=bad_share)
    for sample in (1, 5):
        assert make_settings(side_b_discovery_artist_sample=sample).side_b_discovery_artist_sample == sample
    for bad_sample in (0, 6):
        with pytest.raises(ValidationError):
            make_settings(side_b_discovery_artist_sample=bad_sample)


def test_discovery_settings_read_the_environment(monkeypatch):
    monkeypatch.setenv("SIDE_B_DISCOVERY_ENABLED", "false")
    monkeypatch.setenv("SIDE_B_DISCOVERY_MAX_SHARE", "0.4")
    monkeypatch.setenv("SIDE_B_DISCOVERY_ARTIST_SAMPLE", "2")
    settings = make_settings()
    assert (
        settings.side_b_discovery_enabled,
        settings.side_b_discovery_max_share,
        settings.side_b_discovery_artist_sample,
    ) == (False, 0.4, 2)


def test_env_example_lists_the_discovery_settings():
    from pathlib import Path

    text = (Path(__file__).parent.parent / ".env.example").read_text()
    for name in ("SIDE_B_DISCOVERY_ENABLED", "SIDE_B_DISCOVERY_MAX_SHARE", "SIDE_B_DISCOVERY_ARTIST_SAMPLE"):
        assert f"\n{name}=\n" in text


# --- contract --------------------------------------------------------------------------------------------


def test_origin_is_required_on_an_entry(small_side_a):
    entry = {"track": small_side_a[0].model_dump(mode="json"), "explainability_note": "x"}
    with pytest.raises(ValidationError):
        SideBEntry.model_validate(entry)
    assert SideBEntry.model_validate({**entry, "origin": "discovery"}).origin is Origin.DISCOVERY
    with pytest.raises(ValidationError):
        SideBEntry.model_validate({**entry, "origin": "mystery"})


# --- logging ----------------------------------------------------------------------------------------------


async def test_the_log_line_has_counts_only(caplog):
    caplog.set_level(logging.DEBUG)
    await run(
        slipknot_side_a(), SAME, metal_dataset(), metal_provider(),
        rng=ScriptedRandom(ints=(2, 3)), settings=make_settings(side_b_discovery_max_share=0.5),
    )
    (line,) = side_b_lines(caplog)
    assert SIDE_B_LINE.match(line.string)
    for fragment in (
        "Fresh pick", "Duality", "Blind", "Slipknot", "Korn", "Psychosocial",
        "cdn.example.com", "http", "117",
    ):
        assert fragment not in caplog.text


async def test_failures_log_only_the_error_class(caplog, small_dataset, small_side_a):
    caplog.set_level(logging.DEBUG)
    provider = small_provider(error=RuntimeError("secret-token-in-url"))
    await run(small_side_a, SAME, small_dataset, provider, rng=ScriptedRandom())
    assert "secret-token" not in caplog.text
    assert "RuntimeError" in caplog.text


# --- real provider over a mock transport ---------------------------------------------------------------------


def deezer_transport(seen: list[httpx.Request]):
    search = load_fixture("deezer_artist_search.json")
    rel = load_fixture("deezer_related.json")
    top = load_fixture("deezer_artist_top.json")

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        path = request.url.path
        if path == "/search/artist":
            return httpx.Response(200, json=search)
        if path.endswith("/related"):
            return httpx.Response(200, json=rel)
        if path.endswith("/top"):
            return httpx.Response(200, json=top)
        return httpx.Response(404, json={"error": "x"})

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


@pytest.mark.parametrize("intent", [SAME, DEEP])
@pytest.mark.parametrize("seed", range(5))
async def test_the_real_provider_stays_within_twelve_requests(intent, seed):
    seen: list[httpx.Request] = []
    data = metal_dataset()
    side_a = [playable_slipknot(i) for i in range(5)]
    provider = DeezerDiscovery(deezer_transport(seen), 1.75, FeatureIndex.from_rows(data))
    response = await run(
        side_a, intent, data, provider, rng=random.Random(seed),
        settings=make_settings(side_b_discovery_artist_sample=5),
    )
    assert 0 < len(seen) <= 12
    assert provider.requests_made == len(seen)
    assert response.reason is None
    for entry in response.side_b_tracks:
        if entry.origin is Origin.DISCOVERY:
            assert entry.track.track_id.startswith("dz_")
            assert entry.track.source_badge == "via Deezer"


def playable_slipknot(n: int):
    from test_recommend_side_b import playable

    return playable(Source.DEEZER, f"sa{n}", "Slipknot", f"Side A Song {n}")


# --- endpoint ---------------------------------------------------------------------------------------------------


@pytest.fixture
def endpoint():
    def factory(client, dataset, settings=None):
        app.dependency_overrides[get_settings] = lambda: settings or make_settings()
        app.dependency_overrides[get_http_client] = lambda: client
        app.dependency_overrides[get_adapters] = lambda: [CatalogAdapter(catalog_for(dataset))]
        app.dependency_overrides[get_feature_index] = lambda: FeatureIndex.from_rows(dataset)
        app.dependency_overrides[get_vector_index] = lambda: VectorIndex.from_rows(dataset)
        return TestClient(app)

    yield factory
    app.dependency_overrides.clear()


def test_endpoint_returns_origin_on_every_entry(endpoint):
    data = metal_dataset()
    seen: list[httpx.Request] = []
    client = endpoint(deezer_transport(seen), data)
    response = client.post("/recommend-side-b", json=payload(slipknot_side_a(), SAME))
    assert response.status_code == 200
    body = response.json()
    counts = Counter(entry["origin"] for entry in body["side_b_tracks"])
    # Six dataset tracks: D is 1 whatever the seed (floor(6 * 0.3) = 1).
    assert counts == {"catalog": 6, "discovery": 1}
    for entry in body["side_b_tracks"]:
        assert set(entry) == {"track", "explainability_note", "origin"}
    assert 0 < len(seen) <= 12


def test_endpoint_without_a_discoverable_catalog_still_answers(endpoint):
    data = metal_dataset()
    client = endpoint(routed_client({"api.deezer.com": json_response("deezer_search.json", 500)}), data)
    response = client.post("/recommend-side-b", json=payload(slipknot_side_a(), SAME))
    assert response.status_code == 200
    assert {e["origin"] for e in response.json()["side_b_tracks"]} == {"catalog"}


def test_endpoint_with_discovery_disabled_never_calls_the_catalog(endpoint):
    data = metal_dataset()
    seen: list[httpx.Request] = []
    client = endpoint(
        deezer_transport(seen), data, make_settings(side_b_discovery_enabled=False)
    )
    response = client.post("/recommend-side-b", json=payload(slipknot_side_a(), SAME))
    assert response.status_code == 200
    assert seen == []
    assert {e["origin"] for e in response.json()["side_b_tracks"]} == {"catalog"}


def test_small_catalog_helper_still_covers_every_row(small_dataset):
    assert len(small_catalog(small_dataset)) == len(small_dataset)
