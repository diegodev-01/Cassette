"""Side B without a dataset: live-only mode.

The dataset is gitignored, so on Render it may be missing. Side B then profiles
the Side A with the cascade minus the dataset tiers, sources every track live,
and never falls back to a catalog. Everything here is deterministic: seeded RNG,
fake providers or `httpx.MockTransport`, no network.
"""

import logging
import random
from collections import Counter

import httpx
import pytest
from discovery_helpers import FakeProvider, dtrack
from fastapi.testclient import TestClient
from helpers import make_settings
from test_language_pool import live_tracks, provider
from test_recommend_side_b import CatalogAdapter, catalog_for, payload, pm, playable, with_deadline
from test_replace_side_b import REPLACE_LINE, b_track, request_body, side_b
from test_search_endpoint import lifespan_settings  # noqa: F401 - fixture
from test_side_b_live import (
    chart,
    dataset,
    rich_provider,
    side_a,
)
from test_telemetry_events import HEADERS, REPLACE, SIDE_B, assert_anonymous, side_b_body

from app.config import get_settings
from app.dataset import FeatureIndex
from app.main import app
from app.models.track import AudioFeatures, Source
from app.recommender import VectorIndex
from app.recommender import live_pool as live_pool_module
from app.recommender import resolve as resolve_module
from app.recommender.engine import NO_DATASET_INDEX, catalog_available
from app.recommender.estimate import STATIC_PRIOR, genre_estimate
from app.recommender.models import FallbackReason, Intent
from app.recommender.replace import build_replacement
from app.recommender.resolve import build_side_b_with_telemetry
from app.telemetry import MemoryTelemetryStore
from app.routers.search import (
    get_adapters,
    get_feature_index,
    get_http_client,
    get_vector_index,
)

SAME = "SAME_VIBE"
DEEP = "DEEP_CUT_DISCOVERY"
TWIST = "PLOT_TWIST"
INTENTS = [SAME, DEEP, TWIST]


# --- builders -------------------------------------------------------------------------------


def metal_side():
    """Side A whose genre is known from tags: a tagged iTunes track and an untagged Deezer one."""
    return [
        playable(Source.ITUNES, "it1", "Slipknot", "Psychosocial").model_copy(
            update={"tags": ["Metal"]}
        ),
        playable(Source.DEEZER, "sa2", "Slipknot", "Duality"),
    ]


def dark_side():
    """Side A with its own features (exact tier) and a low valence, so Plot Twist has contrast."""
    return [
        playable(
            Source.DEEZER,
            "dk1",
            "Slipknot",
            "Psychosocial",
            audio_features=AudioFeatures(energy=0.9, valence=0.2, tempo=140.0),
        )
    ]


async def live_only(
    intent,
    live,
    side=None,
    seed=1,
    settings=None,
    max_side_sec=1800,
    exclude=(),
    languages=(),
    adapter=None,
):
    """Side B with no dataset. A catalog adapter is wired in, and must never be used."""
    adapter = adapter or CatalogAdapter(catalog_for(dataset()))
    response, telemetry = await build_side_b_with_telemetry(
        side or side_a(),
        Intent(intent),
        max_side_sec,
        vector_index=None,
        feature_index=FeatureIndex.empty(),
        adapters=[adapter],
        client=None,
        settings=settings or make_settings(),
        live=live,
        rng=random.Random(seed),
        exclude_track_ids=exclude,
        languages=languages,
    )
    live_only.adapter = adapter  # type: ignore[attr-defined]
    return response, telemetry


def ids(response) -> list[str]:
    return [e.track.track_id for e in response.side_b_tracks]


def assert_live_only(response) -> None:
    assert response.side_b_tracks
    assert {e.origin.value for e in response.side_b_tracks} == {"live"}
    assert response.source_mix.model_dump() == {"live": len(response.side_b_tracks), "catalog": 0}
    assert live_only.adapter.calls == 0  # type: ignore[attr-defined]
    assert sum(e.track.duration_sec for e in response.side_b_tracks) <= 1800
    assert len(ids(response)) == len(set(ids(response)))
    assert "(from our mood catalog)" not in " ".join(e.explainability_note for e in response.side_b_tracks)


# --- the index and the mode trigger ------------------------------------------------------------


@pytest.mark.parametrize(
    "vector_index,expected",
    [(None, False), (VectorIndex.from_rows([]), False), (NO_DATASET_INDEX, False)],
)
def test_the_catalog_is_unavailable_for_none_and_empty_indexes(vector_index, expected):
    assert catalog_available(vector_index) is expected


def test_the_catalog_is_available_with_rows():
    assert catalog_available(VectorIndex.from_rows(dataset())) is True


@pytest.mark.parametrize("vector_index", [None, VectorIndex.from_rows([])])
async def test_none_and_an_empty_index_both_run_live_only(vector_index):
    response, _ = await build_side_b_with_telemetry(
        side_a(),
        Intent.SAME_VIBE,
        1800,
        vector_index=vector_index,
        feature_index=FeatureIndex.empty(),
        adapters=[CatalogAdapter({})],
        client=None,
        settings=make_settings(),
        live=rich_provider(),
        rng=random.Random(1),
    )
    assert response.side_b_tracks
    assert {e.origin.value for e in response.side_b_tracks} == {"live"}


# --- each intent returns live tracks ---------------------------------------------------------------


async def test_same_vibe_returns_live_tracks_only():
    response, _ = await live_only(SAME, rich_provider(), side=metal_side())
    assert response.reason is None
    assert_live_only(response)
    assert response.fallback_reason is FallbackReason.NONE
    # The Side A genre came from the tags, so the metal chart is a source.
    assert len(response.side_b_tracks) >= 5


async def test_same_vibe_without_any_tag_still_returns_live_tracks():
    response, _ = await live_only(SAME, rich_provider())
    assert response.reason is None
    assert_live_only(response)


async def test_deep_cut_with_no_side_a_artists():
    response, _ = await live_only(DEEP, rich_provider(), side=metal_side())
    assert response.reason is None
    assert_live_only(response)
    artists = Counter(e.track.artist.casefold() for e in response.side_b_tracks)
    assert max(artists.values()) == 1
    assert not any("slipknot" in artist for artist in artists)


def collab_provider() -> FakeProvider:
    """Own tracks by Slipknot, a Korn track crediting Slipknot, and plain Korn tracks."""
    return rich_provider(
        tops={
            "117": [dtrack("o1", "Slipknot", "Own One")],
            "1327": [
                dtrack("mc", "Korn feat. Slipknot", "Collab", rank=1000),
                *[dtrack(f"k{i}", "Korn", f"Korn Song {i}", rank=i * 10_000) for i in range(1, 5)],
            ],
            "935": [dtrack(f"p{i}", "Drowning Pool", f"Pool Song {i}", rank=i * 9_000) for i in range(1, 5)],
        },
        charts={},
        trending={},
    )


async def test_deep_cut_excludes_multi_credit_side_a_artists_and_same_vibe_does_not():
    side = [playable(Source.DEEZER, "sa1", "Slipknot", "Psychosocial")]
    collab_in_same = False
    for seed in range(8):
        deep, _ = await live_only(DEEP, collab_provider(), side=side, seed=seed)
        titles = {e.track.title for e in deep.side_b_tracks}
        assert "Collab" not in titles and "Own One" not in titles
        same, _ = await live_only(SAME, collab_provider(), side=side, seed=seed)
        collab_in_same = collab_in_same or "Collab" in {e.track.title for e in same.side_b_tracks}
    # The collab is a normal candidate for Same Vibe, so the Deep Cut exclusion is what removed it.
    assert collab_in_same


async def test_plot_twist_keeps_the_valence_contrast_on_estimated_features(monkeypatch):
    picked: list = []
    original = resolve_module.select_live

    def spy(*args, **kwargs):
        result = original(*args, **kwargs)
        picked.extend(result)
        return result

    monkeypatch.setattr(resolve_module, "select_live", spy)
    response, telemetry = await live_only(TWIST, rich_provider(), side=dark_side())
    assert response.reason is None
    assert_live_only(response)
    assert telemetry.profile is not None
    profile_valence = telemetry.profile["valence"]
    assert profile_valence == pytest.approx(0.2)
    assert picked
    from app.recommender.engine import passes_valence_contrast

    by_id = {p.track.track_id: p for p in picked}
    for entry in response.side_b_tracks:
        pick = by_id[entry.track.track_id]
        assert pick.candidate.live is not None
        assert passes_valence_contrast(pick.candidate.row.valence, profile_valence)


async def test_plot_twist_with_no_contrast_returns_an_empty_list_not_filler():
    # An untagged Side A is `default` (valence 0.505): no estimated live track is 0.3 away.
    response, _ = await live_only(TWIST, rich_provider())
    assert response.side_b_tracks == []
    assert response.reason is not None


# --- the profile: untagged Deezer is default, a tagged iTunes track is genre ----------------------


async def test_untagged_deezer_side_a_is_default_and_uses_the_static_prior():
    response, telemetry = await live_only(SAME, rich_provider())
    assert response.profile_match.model_dump() == pm(default=1)
    assert telemetry.profile == pytest.approx(
        {"energy": STATIC_PRIOR.energy, "valence": STATIC_PRIOR.valence, "tempo": STATIC_PRIOR.tempo}
    )
    assert not telemetry.genres


async def test_a_tagged_itunes_track_is_genre_and_default_adds_nothing_next_to_it():
    response, telemetry = await live_only(SAME, rich_provider(), side=metal_side())
    assert response.profile_match.model_dump() == pm(genre=1, default=1)
    expected = genre_estimate(["Metal"])
    assert expected is not None
    assert telemetry.profile == pytest.approx(
        {"energy": expected.energy, "valence": expected.valence, "tempo": expected.tempo}
    )
    assert [genre for genre, _ in telemetry.genres] == ["metal"]
    assert telemetry.catalog is False


async def test_own_features_are_exact_and_the_artist_tier_never_matches():
    side = [
        *dark_side(),
        playable(Source.DEEZER, "sa2", "Slipknot", "Duality"),
        playable(Source.ITUNES, "it3", "Someone", "Song").model_copy(update={"tags": ["Rock"]}),
    ]
    response, _ = await live_only(SAME, rich_provider(), side=side)
    assert response.profile_match.model_dump() == pm(exact=1, genre=1, default=1)
    assert response.profile_match.estimated_by.artist == 0


@pytest.mark.parametrize("size", [1, 2, 4])
async def test_profile_match_sums_to_the_side_a_size(size):
    pool = [
        *dark_side(),
        playable(Source.DEEZER, "x2", "Nobody", "Untagged"),
        *metal_side()[:1],
        playable(Source.DEEZER, "x4", " ", " "),
    ]
    response, _ = await live_only(SAME, rich_provider(), side=pool[:size])
    match = response.profile_match
    assert match.exact + match.estimated + match.ignored == size
    by = match.estimated_by
    assert by.artist + by.genre + by.default == match.estimated


async def test_a_side_a_with_nothing_usable_is_insufficient_audio_features():
    blank = [playable(Source.DEEZER, "b1", " ", " ")]
    response, _ = await live_only(SAME, rich_provider(), side=blank)
    assert response.reason is not None and response.reason.value == "insufficient_audio_features"
    assert response.profile_match.ignored == 1
    assert response.side_b_tracks == []


# --- live failures: 200, an empty list, and a truthful reason --------------------------------------


FAILURES = [
    pytest.param(
        lambda: rich_provider(delay=3.0), with_deadline(0.5), FallbackReason.LIVE_TIMEOUT,
        "no_playable_matches", id="deadline-timeout",
    ),
    pytest.param(
        lambda: FakeProvider(fail={"timeout": 4}), None, FallbackReason.LIVE_TIMEOUT,
        "no_playable_matches", id="lookup-timeouts",
    ),
    pytest.param(
        lambda: FakeProvider(fail={"rate_limited": 3, "timeout": 1}), None,
        FallbackReason.LIVE_RATE_LIMITED, "no_playable_matches", id="rate-limited",
    ),
    pytest.param(
        lambda: FakeProvider(fail={"error": 2}), None, FallbackReason.LIVE_ERROR,
        "no_playable_matches", id="lookup-errors",
    ),
    pytest.param(
        lambda: rich_provider(error=RuntimeError("secret https://x.example/t")), None,
        FallbackReason.LIVE_ERROR, "no_playable_matches", id="exception",
    ),
    pytest.param(
        lambda: FakeProvider(), None, FallbackReason.TOO_FEW_LIVE, "no_candidates",
        id="nothing-found",
    ),
    pytest.param(lambda: None, None, FallbackReason.LIVE_DISABLED, "no_candidates", id="live-off"),
]


@pytest.mark.parametrize("intent", INTENTS)
@pytest.mark.parametrize("make,settings,fallback,reason", FAILURES)
async def test_failed_live_gives_an_empty_side_with_the_right_reasons(
    intent, make, settings, fallback, reason
):
    response, _ = await live_only(intent, make(), side=metal_side(), settings=settings)
    assert response.side_b_tracks == []
    assert response.reason is not None and response.reason.value == reason
    assert response.fallback_reason is fallback
    assert response.source_mix.model_dump() == {"live": 0, "catalog": 0}
    assert response.profile_match.estimated_by.default == 1
    assert live_only.adapter.calls == 0  # type: ignore[attr-defined]


async def test_live_that_found_tracks_that_do_not_fit_is_no_playable_matches():
    # 60 s of room, 200 s tracks: the pool has picks, none fit.
    response, _ = await live_only(SAME, rich_provider(), side=metal_side(), max_side_sec=60)
    assert response.side_b_tracks == []
    assert response.reason is not None and response.reason.value == "no_playable_matches"
    assert response.fallback_reason is FallbackReason.TOO_FEW_LIVE


async def test_a_partial_live_side_is_returned_as_it_is():
    live = FakeProvider(artists={"Slipknot": "117"}, charts={"metal": chart("m", 3)})
    response, _ = await live_only(SAME, live, side=metal_side())
    assert len(response.side_b_tracks) == 3
    assert {e.origin.value for e in response.side_b_tracks} == {"live"}
    assert response.reason is None
    assert response.fallback_reason is FallbackReason.TOO_FEW_LIVE
    assert live_only.adapter.calls == 0  # type: ignore[attr-defined]


async def test_a_live_failure_while_composing_returns_empty_without_a_catalog(monkeypatch, caplog):
    caplog.set_level(logging.INFO)

    def broken(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(resolve_module, "explain_live", broken)
    response, _ = await live_only(SAME, rich_provider(), side=metal_side())
    assert response.side_b_tracks == []
    assert response.fallback_reason is FallbackReason.LIVE_ERROR
    assert response.reason is not None and response.reason.value == "no_playable_matches"
    assert any("no catalog to fall back on" in r.getMessage() for r in caplog.records)
    assert "boom" not in caplog.text


# --- exclude_track_ids and language tiers -----------------------------------------------------------


async def test_exclude_track_ids_are_never_returned():
    first, _ = await live_only(SAME, rich_provider(), side=metal_side(), seed=3)
    excluded = ids(first)[:3]
    second, _ = await live_only(SAME, rich_provider(), side=metal_side(), seed=3, exclude=excluded)
    assert second.side_b_tracks
    assert not set(excluded) & set(ids(second))


async def test_language_tiers_apply_in_live_only_mode():
    live = provider(charts={"metal": [*live_tracks("en", 12), *live_tracks("es", 12)]})
    response, _ = await live_only(SAME, live, side=metal_side(), languages=["es"])
    assert_live_only(response)
    mix = response.language_mix
    assert mix.in_pool > 0
    assert [e.language for e in response.side_b_tracks[: mix.in_pool]] != []
    # The `in` tier fills the side first: no `out` track is needed here.
    assert mix.out_of_pool == 0 or mix.in_pool >= 5
    languages = Counter(e.language for e in response.side_b_tracks)
    assert languages["es"] == mix.in_pool


async def test_out_of_pool_tracks_only_fill_when_the_side_is_below_the_minimum():
    live = provider(charts={"metal": live_tracks("en", 12)})
    response, _ = await live_only(SAME, live, side=metal_side(), languages=["es"])
    assert response.side_b_tracks
    assert response.language_fallback is True
    assert response.language_mix.out_of_pool == len(response.side_b_tracks)


# --- replace ----------------------------------------------------------------------------------------


async def replace_live_only(live, current=None, index=2, max_side_sec=1800, seed=1, side=None, **kw):
    adapter = CatalogAdapter(catalog_for(dataset()))
    response = await build_replacement(
        side or metal_side(),
        Intent.SAME_VIBE,
        max_side_sec,
        current if current is not None else side_b(),
        index,
        vector_index=None,
        feature_index=FeatureIndex.empty(),
        adapters=[adapter],
        client=None,
        settings=kw.pop("settings", make_settings()),
        live=live,
        rng=random.Random(seed),
        **kw,
    )
    assert adapter.calls == 0
    return response


async def test_replace_finds_a_live_replacement_within_the_budget():
    live = FakeProvider(
        artists={"Slipknot": "117"},
        charts={
            "metal": [
                dtrack("big", "Big Band", "Too Long", duration=420),
                *[dtrack(f"c{i}", f"Chart Band {i}", f"Chart {i}", duration=300) for i in range(4)],
            ]
        },
    )
    # The other five tracks use 1400 s: 400 s are left.
    response = await replace_live_only(live, current=side_b(6, duration=280))
    assert response.entry is not None
    assert response.entry.origin.value == "live"
    assert response.entry.track.duration_sec <= 400
    assert response.entry.track.title != "Too Long"
    assert response.reason is None
    assert response.fallback_reason is FallbackReason.NONE


async def test_replace_without_a_dataset_returns_no_replacement_when_nothing_fits():
    tight = [b_track(0), *[b_track(i, duration=359) for i in range(1, 6)]]  # 5 s of budget
    response = await replace_live_only(rich_provider(), current=tight, index=0)
    assert response.entry is None
    assert response.reason is not None and response.reason.value == "no_replacement"


@pytest.mark.parametrize(
    "make,fallback",
    [
        (lambda: FakeProvider(fail={"rate_limited": 3}), FallbackReason.LIVE_RATE_LIMITED),
        (lambda: rich_provider(error=RuntimeError("x")), FallbackReason.LIVE_ERROR),
        (lambda: None, FallbackReason.LIVE_DISABLED),
    ],
)
async def test_replace_without_a_dataset_and_failed_live_has_no_replacement(make, fallback):
    response = await replace_live_only(make())
    assert response.entry is None
    assert response.reason is not None and response.reason.value == "no_replacement"
    assert response.fallback_reason is fallback


async def test_replace_without_a_dataset_honours_exclusions_and_the_other_side_b_tracks():
    current = side_b(6)
    live = FakeProvider(
        artists={"Slipknot": "117"},
        charts={"metal": [dtrack("x1", "Band X", "Song X"), dtrack("x2", "Band Y", "Song Y")]},
    )
    response = await replace_live_only(live, current=current, exclude_track_ids=["dz_x1"])
    assert response.entry is not None
    assert response.entry.track.track_id == "dz_x2"


async def test_replace_counts_stay_honest_without_a_dataset():
    response = await replace_live_only(rich_provider())
    assert response.profile_match.model_dump() == pm(genre=1, default=1)


# --- logging: catalog=available|unavailable ------------------------------------------------------------


def info_lines(caplog, prefix: str) -> list[str]:
    return [
        r.getMessage()
        for r in caplog.records
        if r.name.startswith("app.recommender") and r.getMessage().startswith(prefix)
    ]


async def test_the_side_b_info_line_says_the_catalog_is_unavailable(caplog):
    caplog.set_level(logging.INFO)
    await live_only(SAME, rich_provider(), side=metal_side())
    (line,) = info_lines(caplog, "side b: intent=")
    assert " catalog=unavailable " in line
    assert "catalog_fitted=0" in line
    # Only counts: no titles, artists or URLs.
    for fragment in ("Slipknot", "Psychosocial", "http", "cdn.example.com"):
        assert fragment not in caplog.text


async def test_the_side_b_info_line_for_an_empty_live_only_result(caplog):
    caplog.set_level(logging.INFO)
    await live_only(SAME, FakeProvider(), side=metal_side())
    (line,) = info_lines(caplog, "side b: intent=")
    assert " catalog=unavailable " in line
    assert "reason=no_candidates" in line and "fitted=0" in line


async def test_the_replace_info_line_says_the_catalog_is_unavailable(caplog):
    caplog.set_level(logging.INFO)
    await replace_live_only(rich_provider())
    (line,) = info_lines(caplog, "side b replace: intent=")
    match = REPLACE_LINE.match(line)
    assert match is not None
    assert match.group(8) == "unavailable"


async def test_the_replace_info_line_for_an_early_return_also_has_the_catalog_field(caplog):
    caplog.set_level(logging.INFO)
    blank = [playable(Source.DEEZER, "b1", " ", " ")]
    await replace_live_only(rich_provider(), side=blank)
    (line,) = info_lines(caplog, "side b replace: intent=")
    assert " catalog=unavailable " in line


# --- the endpoints: no dataset is a normal, successful request ------------------------------------------


@pytest.fixture
def endpoint():
    """A client factory: `make(http_client, dataset=False)`. The telemetry store is in `make.store`."""
    store = MemoryTelemetryStore()

    def make(client, settings=None, dataset: bool = False) -> TestClient:
        rows = globals()["dataset"]()
        app.dependency_overrides[get_settings] = lambda: settings or make_settings()
        app.dependency_overrides[get_http_client] = lambda: client
        app.dependency_overrides[get_adapters] = lambda: [CatalogAdapter(catalog_for(rows))]
        if dataset:
            app.dependency_overrides[get_feature_index] = lambda: FeatureIndex.from_rows(rows)
            app.dependency_overrides[get_vector_index] = lambda: VectorIndex.from_rows(rows)
        else:
            app.dependency_overrides[get_feature_index] = lambda: FeatureIndex.empty()
            app.dependency_overrides[get_vector_index] = lambda: None
        app.state.telemetry = store
        return TestClient(app)

    make.store = store  # type: ignore[attr-defined]
    yield make
    app.dependency_overrides.clear()


@pytest.fixture
def no_dataset_client(endpoint):
    return endpoint


def test_the_endpoint_returns_live_tracks_without_a_dataset(no_dataset_client):
    seen: list[httpx.Request] = []
    from test_side_b_live import catalog_transport

    client = no_dataset_client(catalog_transport(seen))
    for intent in INTENTS:
        response = client.post("/recommend-side-b", json=payload(side_a(), intent))
        assert response.status_code == 200
        body = response.json()
        assert body["reason"] != "dataset_unavailable"
        assert {e["origin"] for e in body["side_b_tracks"]} <= {"live"}
        assert body["source_mix"]["catalog"] == 0
        if intent == SAME:
            # The fixtures only hold Slipknot-adjacent tracks, which Deep Cut excludes.
            assert body["side_b_tracks"]
    assert seen


@pytest.mark.parametrize(
    "status,fallback",
    [(500, "live_error"), (429, "live_rate_limited")],
)
def test_the_endpoint_answers_200_with_an_empty_list_when_every_source_fails(
    no_dataset_client, status, fallback
):
    def failing(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={})

    client = no_dataset_client(httpx.AsyncClient(transport=httpx.MockTransport(failing)))
    response = client.post("/recommend-side-b", json=payload(side_a(), SAME))
    assert response.status_code == 200
    body = response.json()
    assert body["side_b_tracks"] == []
    assert body["reason"] == "no_playable_matches"
    assert body["fallback_reason"] == fallback
    assert body["source_mix"] == {"live": 0, "catalog": 0}


def test_the_endpoint_answers_200_with_an_empty_list_when_every_source_times_out(no_dataset_client):
    def slow(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    client = no_dataset_client(httpx.AsyncClient(transport=httpx.MockTransport(slow)))
    response = client.post("/recommend-side-b", json=payload(side_a(), SAME))
    assert response.status_code == 200
    body = response.json()
    assert body["side_b_tracks"] == []
    assert body["reason"] == "no_playable_matches"
    assert body["fallback_reason"] == "live_timeout"


def test_the_replace_endpoint_works_without_a_dataset(no_dataset_client):
    from test_side_b_live import catalog_transport

    client = no_dataset_client(catalog_transport([]))
    response = client.post("/recommend-side-b/replace", json=request_body())
    assert response.status_code == 200
    body = response.json()
    assert body["reason"] in (None, "no_replacement")
    assert body["reason"] != "dataset_unavailable"
    if body["entry"] is not None:
        assert body["entry"]["origin"] == "live"


def test_no_endpoint_ever_returns_dataset_unavailable(no_dataset_client):
    client = no_dataset_client(None)
    for intent in INTENTS:
        body = client.post("/recommend-side-b", json=payload(side_a(), intent)).json()
        assert body["reason"] != "dataset_unavailable"
    assert client.post("/recommend-side-b/replace", json=request_body()).json()["reason"] == (
        "no_replacement"
    )


# --- lifespan: DATASET_PATH pointing to a missing file ---------------------------------------------------------


def test_lifespan_with_a_missing_dataset_still_serves_live_tracks(lifespan_settings, tmp_path):  # noqa: F811
    from test_side_b_live import catalog_transport

    lifespan_settings(dataset_path=tmp_path / "missing.csv")
    seen: list[httpx.Request] = []
    app.dependency_overrides[get_http_client] = lambda: catalog_transport(seen)
    app.dependency_overrides[get_settings] = lambda: make_settings()
    app.dependency_overrides[get_adapters] = lambda: [CatalogAdapter({})]
    try:
        with TestClient(app) as client:
            assert app.state.vector_index is None
            assert len(app.state.feature_index) == 0
            response = client.post("/recommend-side-b", json=payload(side_a(), SAME))
            replaced = client.post("/recommend-side-b/replace", json=request_body())
    finally:
        app.dependency_overrides.clear()
    assert response.status_code == 200
    body = response.json()
    assert body["reason"] is None
    assert body["side_b_tracks"]
    assert {e["origin"] for e in body["side_b_tracks"]} == {"live"}
    assert body["source_mix"]["catalog"] == 0
    assert replaced.status_code == 200
    assert replaced.json()["reason"] != "dataset_unavailable"
    assert seen


# --- telemetry: `cat` --------------------------------------------------------------------------------------------


def test_telemetry_marks_side_b_without_a_dataset_with_cat_0(endpoint):
    from test_side_b_live import catalog_transport

    client = endpoint(catalog_transport([]))
    response = client.post(SIDE_B, json=side_b_body(), headers=HEADERS)
    assert response.status_code == 200
    replaced = client.post(REPLACE, json=request_body(), headers=HEADERS)
    assert replaced.status_code == 200
    events = endpoint.store.events
    assert [e["event"] for e in events] == ["side_b_generated", "track_replaced"]
    assert [e["cat"] for e in events] == [0, 0]
    assert all(e["sm"]["c"] == 0 for e in events if "sm" in e)
    assert_anonymous(events)


def test_telemetry_marks_side_b_with_a_dataset_with_cat_1(endpoint):
    from test_side_b_live import catalog_transport

    client = endpoint(catalog_transport([]), dataset=True)
    client.post(SIDE_B, json=side_b_body(), headers=HEADERS)
    client.post(REPLACE, json=request_body(), headers=HEADERS)
    events = endpoint.store.events
    assert [e["cat"] for e in events] == [1, 1]
    assert_anonymous(events)


def test_cat_is_an_allowed_attribute_and_keeps_items_small():
    from datetime import UTC, datetime

    from app.telemetry.items import ATTRIBUTES, build_item, item_size

    assert "cat" in ATTRIBUTES
    event = {"event": "side_b_generated", "i": "SAME_VIBE", "cat": 0, "tr": ["dz_1:l"] * 30}
    item, dropped = build_item(event, datetime.now(UTC), 180)
    assert dropped == 0 and item["cat"] == 0
    assert item_size(item) < 1000


# --- the pool does not need a dataset index --------------------------------------------------------------------------


async def test_the_pool_runs_on_the_empty_index():
    from app.recommender.genres import GenreProfile

    live = rich_provider()
    pool = await live_pool_module.build_pool(
        Intent.SAME_VIBE,
        metal_side(),
        live,
        random.Random(1),
        vector_index=NO_DATASET_INDEX,
        feature_index=None,
        profile={"energy": 0.9, "valence": 0.3, "tempo": 140.0},
        genre_profile=GenreProfile.from_tracks([(frozenset({"metal"}), 1.0)]),
        artist_sample=3,
    )
    assert pool.picks
    assert all(p.candidate.live is not None for p in pool.picks)
