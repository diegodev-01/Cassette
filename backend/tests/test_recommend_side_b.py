import asyncio
import logging
import re
import threading
import time
from collections.abc import Callable

import pytest
from fastapi.testclient import TestClient
from helpers import FIXTURES, make_settings, routed_client, status_response
from test_engine import drow, features, track

from app.aggregator.adapters import build_adapters
from app.aggregator.dedup import dedup_key
from app.config import get_settings
from app.dataset import DatasetRow, FeatureIndex, load_dataset
from app.main import app
from app.models.track import (
    AudioFeatures,
    Playback,
    PlaybackType,
    Source,
    Track,
    make_track_id,
)
from app.recommender import VectorIndex
from app.recommender.models import Intent, SideBCandidate
from app.recommender.resolve import (
    REASON_NO_CANDIDATES,
    REASON_NO_PLAYABLE_MATCHES,
    Resolved,
    build_side_b,
    candidate_count,
    fit_tracks,
    resolve_candidates,
)
from app.recommender.smoothing import SMOOTH_TRANSITION_BPM, tempo_gap
from app.routers.search import (
    get_adapters,
    get_feature_index,
    get_http_client,
    get_vector_index,
)

SAMPLE = FIXTURES / "dataset_sample.csv"
URL = "https://cdn.example.com/a.mp3"
SOURCE_NAMES = [s.value.lower() for s in Source]
INTENTS = [i.value for i in Intent]

# --- builders -------------------------------------------------------------


def pm(exact=0, artist=0, genre=0, default=0, ignored=0) -> dict:
    """The `profile_match` object of a response."""
    return {
        "exact": exact,
        "estimated": artist + genre + default,
        "ignored": ignored,
        "estimated_by": {"artist": artist, "genre": genre, "default": default},
    }


def playable(
    source: Source,
    native: str,
    artist: str,
    title: str,
    duration: int = 200,
    audio_features: AudioFeatures | None = None,
) -> Track:
    return Track(
        track_id=make_track_id(source, native),
        source=source,
        title=title,
        artist=artist,
        duration_sec=duration,
        playback=Playback(type=PlaybackType.PREVIEW, url=URL),
        audio_features=audio_features,
    )


def catalog_for(
    rows: list[DatasetRow],
    source: Source = Source.DEEZER,
    duration: Callable[[DatasetRow], int] = lambda row: row.duration_sec or 200,
) -> dict[str, list[Track]]:
    """Query -> playable track for each dataset row (same artist and title)."""
    return {
        f"{r.artist} {r.title}": [
            playable(source, r.dataset_id, r.artist, r.title, duration(r))
        ]
        for r in rows
    }


class CatalogAdapter:
    """Fake source: answers from a query -> tracks mapping and records usage."""

    def __init__(
        self,
        catalog: dict[str, list[Track]],
        source: Source = Source.DEEZER,
        delay: float = 0.0,
        fail: bool = False,
    ) -> None:
        self.source = source
        self.catalog = catalog
        self.delay = delay
        self.fail = fail
        self.calls = 0
        self.current = 0
        self.peak = 0
        self.cancelled = 0
        self.queries: list[str] = []
        self.limits: list[int] = []

    @classmethod
    def enabled(cls, settings) -> bool:
        return True

    async def search(self, client, query, limit):
        self.calls += 1
        self.queries.append(query)
        self.limits.append(limit)
        self.current += 1
        self.peak = max(self.peak, self.current)
        try:
            if self.delay:
                await asyncio.sleep(self.delay)
            if self.fail:
                raise RuntimeError("boom")
            return list(self.catalog.get(query, []))
        except asyncio.CancelledError:
            self.cancelled += 1
            raise
        finally:
            self.current -= 1


def as_track(row: DatasetRow, **kwargs) -> Track:
    return playable(Source.DEEZER, f"side{row.dataset_id}", row.artist, row.title, **kwargs)


def with_deadline(seconds: float):
    """Settings with a shortened deadline (bypasses the 2s lower bound on purpose)."""
    return make_settings().model_copy(update={"side_b_resolve_deadline_sec": seconds})


@pytest.fixture(scope="module")
def sample_rows() -> list[DatasetRow]:
    return load_dataset(SAMPLE)


@pytest.fixture(scope="module")
def sample_indexes(sample_rows):
    return VectorIndex.from_rows(sample_rows), FeatureIndex.from_rows(sample_rows)


@pytest.fixture(scope="module")
def enrichable_rows(sample_rows, sample_indexes) -> list[DatasetRow]:
    """Rows with an unambiguous feature lookup (ds5 and ds6 share a key)."""
    _, feature_index = sample_indexes
    rows = [r for r in sample_rows if feature_index.lookup(r.artist, r.title) is not None]
    assert 0 < len(rows) < len(sample_rows)
    return rows


@pytest.fixture
def sample_side_a(sample_rows) -> list[Track]:
    by_id = {r.dataset_id: r for r in sample_rows}
    return [as_track(by_id[i]) for i in ("ds1", "ds14", "ds20")]


# Small dataset with fully controlled ordering. Side A has a profile of
# energy 0.5, valence 0.5, tempo 130, so the score order follows the tempo
# distance: r1, r2, r4, r3, r5. BPM smoothing (half/double tempo counts as
# equal) gives r1, r5, r2, r4, r3.
SMALL_TEMPOS = {"r1": 130.0, "r2": 135.0, "r3": 160.0, "r4": 140.0, "r5": 65.0}
SCORE_ORDER = ["r1", "r2", "r4", "r3", "r5"]
SMOOTHED_ORDER = ["r1", "r5", "r2", "r4", "r3"]


@pytest.fixture(scope="module")
def small_rows() -> list[DatasetRow]:
    return [drow(i, tempo=t) for i, t in SMALL_TEMPOS.items()]


@pytest.fixture
def small_side_a() -> list[Track]:
    return [track("Nobody", "Side A Song", features(0.5, 0.5, 130.0))]


def small_catalog(rows, durations=None) -> dict[str, list[Track]]:
    durations = durations or {}
    return catalog_for(rows, duration=lambda r: durations.get(r.dataset_id, 200))


def ids_of(response) -> list[str]:
    return [e.track.track_id.removeprefix("dz_") for e in response.side_b_tracks]


async def run_service(
    side_a,
    intent,
    max_side_sec,
    adapters,
    vector_index,
    feature_index,
    settings=None,
):
    return await build_side_b(
        side_a,
        Intent(intent),
        max_side_sec,
        vector_index=vector_index,
        feature_index=feature_index,
        adapters=adapters,
        client=None,
        settings=settings or make_settings(),
    )


# --- candidate count --------------------------------------------------------


@pytest.mark.parametrize(
    "max_side_sec,expected",
    [(60, 3), (210, 3), (211, 6), (1800, 27), (2700, 39), (4200, 60), (9000, 60)],
)
def test_candidate_count_overfetches_and_caps(max_side_sec, expected):
    assert candidate_count(max_side_sec) == expected


def test_candidate_count_never_exceeds_60():
    assert max(candidate_count(s) for s in range(60, 20000, 30)) == 60


# --- happy path per intent ----------------------------------------------------


@pytest.mark.parametrize("intent", INTENTS)
async def test_happy_path_returns_playable_entries_with_notes(
    intent, sample_rows, sample_indexes, sample_side_a
):
    vector_index, feature_index = sample_indexes
    adapter = CatalogAdapter(catalog_for(sample_rows))
    response = await run_service(
        sample_side_a, intent, 1800, [adapter], vector_index, feature_index
    )
    assert response.reason is None
    assert response.side_b_tracks
    total = 0
    for entry in response.side_b_tracks:
        assert entry.track.source_badge == f"via {entry.track.source.value}"
        assert entry.track.playback.type in (PlaybackType.STREAM, PlaybackType.PREVIEW)
        assert entry.track.playback.url is not None
        note = entry.explainability_note
        assert note.strip()
        assert "http" not in note.lower()
        assert not any(name in note.lower() for name in SOURCE_NAMES)
        total += entry.track.duration_sec
    assert total <= 1800


@pytest.fixture
def make_client():
    def factory(
        adapters,
        vector_index,
        feature_index=None,
        settings=None,
        client=None,
    ) -> TestClient:
        settings = settings or make_settings()
        app.dependency_overrides[get_settings] = lambda: settings
        app.dependency_overrides[get_http_client] = lambda: client
        app.dependency_overrides[get_adapters] = lambda: adapters
        app.dependency_overrides[get_feature_index] = lambda: (
            feature_index if feature_index is not None else FeatureIndex.empty()
        )
        app.dependency_overrides[get_vector_index] = lambda: vector_index
        return TestClient(app)

    yield factory
    app.dependency_overrides.clear()


def payload(side_a: list[Track], intent="SAME_VIBE", max_side_sec=1800) -> dict:
    return {
        "side_a_tracks": [t.model_dump(mode="json") for t in side_a],
        "intent": intent,
        "max_side_sec": max_side_sec,
    }


@pytest.mark.parametrize("intent", INTENTS)
def test_endpoint_happy_path_per_intent(
    intent, make_client, sample_rows, sample_indexes, sample_side_a
):
    vector_index, feature_index = sample_indexes
    adapter = CatalogAdapter(catalog_for(sample_rows))
    client = make_client([adapter], vector_index, feature_index)
    response = client.post("/recommend-side-b", json=payload(sample_side_a, intent))
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {
        "side_b_tracks", "reason", "profile_match", "source_mix", "fallback_reason",
        "language_mix", "language_fallback"
    }
    assert body["profile_match"] == pm(exact=3)
    assert body["reason"] is None
    assert body["side_b_tracks"]
    # No HTTP client in this fixture, so live discovery is off.
    assert body["fallback_reason"] == "live_disabled"
    assert body["source_mix"] == {"live": 0, "catalog": len(body["side_b_tracks"])}
    for entry in body["side_b_tracks"]:
        assert set(entry) == {"track", "explainability_note", "origin", "language"}
        assert entry["origin"] == "catalog"
        assert entry["explainability_note"].endswith("(from our mood catalog)")
        track_json = entry["track"]
        Track.model_validate(track_json)
        assert track_json["source_badge"] == "via Deezer"
        assert track_json["playback"]["type"] == "preview"
        assert entry["explainability_note"].strip()
        assert "http" not in entry["explainability_note"].lower()
        assert not any(n in entry["explainability_note"].lower() for n in SOURCE_NAMES)
    assert sum(e["track"]["duration_sec"] for e in body["side_b_tracks"]) <= 1800


def test_intents_return_different_selections(
    make_client, sample_rows, sample_indexes, sample_side_a
):
    vector_index, feature_index = sample_indexes
    adapter = CatalogAdapter(catalog_for(sample_rows))
    client = make_client([adapter], vector_index, feature_index)
    selections = {}
    for intent in INTENTS:
        body = client.post("/recommend-side-b", json=payload(sample_side_a, intent)).json()
        selections[intent] = {e["track"]["track_id"] for e in body["side_b_tracks"]}
    assert len({frozenset(s) for s in selections.values()}) == 3
    # Deep Cut leaves out every Side A artist; Plot Twist flips the mood.
    side_a_artists = {t.artist for t in sample_side_a}
    deep = client.post(
        "/recommend-side-b", json=payload(sample_side_a, "DEEP_CUT_DISCOVERY")
    ).json()
    assert not {e["track"]["artist"] for e in deep["side_b_tracks"]} & side_a_artists


# --- strict matching ------------------------------------------------------------


def candidate(row: DatasetRow, score: float = 0.1) -> SideBCandidate:
    return SideBCandidate(row=row, score=score)


async def resolve(candidates, adapters, timeout=1.75, deadline=5.0):
    return await resolve_candidates(candidates, adapters, None, timeout, deadline)


async def test_near_miss_title_is_not_accepted():
    row = drow("x1", artist="Velvet Comet")
    near_misses = [
        playable(Source.DEEZER, "1", "Velvet Comet", "Title x1 Pt. 2"),
        playable(Source.DEEZER, "2", "Velvet Comet", "Title x1 (Live)"),
        playable(Source.DEEZER, "3", "Velvet Comet Tribute", "Title x1"),
    ]
    adapter = CatalogAdapter({f"{row.artist} {row.title}": near_misses})
    resolved, timed_out = await resolve([candidate(row)], [adapter])
    assert resolved == []
    assert timed_out == 0


async def test_exact_match_is_found_after_a_near_miss():
    row = drow("x1", artist="Velvet Comet")
    results = [
        playable(Source.DEEZER, "1", "Velvet Comet", "Title x1 Pt. 2"),
        playable(Source.DEEZER, "2", "velvet comet", "TITLE X1 (feat. Someone)"),
    ]
    adapter = CatalogAdapter({f"{row.artist} {row.title}": results})
    resolved, _ = await resolve([candidate(row)], [adapter])
    assert [r.track.track_id for r in resolved] == ["dz_2"]


async def test_query_is_artist_and_title_with_limit_5():
    row = drow("x1", artist="Velvet Comet")
    adapter = CatalogAdapter({})
    await resolve([candidate(row)], [adapter])
    assert adapter.queries == ["Velvet Comet Title x1"]
    assert adapter.limits == [5]


@pytest.mark.parametrize(
    "adapter_order",
    [
        [Source.ITUNES, Source.DEEZER, Source.SOUNDCLOUD],
        [Source.SOUNDCLOUD, Source.DEEZER, Source.ITUNES],
    ],
)
async def test_higher_priority_source_wins(adapter_order):
    row = drow("x1", artist="Velvet Comet")
    adapters = [
        CatalogAdapter(
            {
                f"{row.artist} {row.title}": [
                    playable(source, "9", row.artist, row.title)
                ]
            },
            source=source,
        )
        for source in adapter_order
    ]
    resolved, _ = await resolve([candidate(row)], adapters)
    assert [r.track.source for r in resolved] == [Source.SOUNDCLOUD]


async def test_unplayable_exact_match_is_not_accepted():
    row = drow("x1", artist="Velvet Comet")
    embed = Track(
        track_id="dz_1",
        source=Source.DEEZER,
        title=row.title,
        artist=row.artist,
        duration_sec=200,
        playback=Playback(type=PlaybackType.EMBED, url=URL),
    )
    adapter = CatalogAdapter({f"{row.artist} {row.title}": [embed]})
    resolved, _ = await resolve([candidate(row)], [adapter])
    assert resolved == []


async def test_failing_source_is_skipped_silently():
    row = drow("x1", artist="Velvet Comet")
    broken = CatalogAdapter({}, source=Source.SOUNDCLOUD, fail=True)
    good = CatalogAdapter(
        {f"{row.artist} {row.title}": [playable(Source.DEEZER, "1", row.artist, row.title)]}
    )
    resolved, _ = await resolve([candidate(row)], [broken, good])
    assert [r.track.track_id for r in resolved] == ["dz_1"]


# --- fitting ----------------------------------------------------------------------


async def test_fitting_skips_long_track_and_allows_exact_fit(
    small_rows, small_side_a
):
    vector_index = VectorIndex.from_rows(small_rows)
    # Score order r1, r2, r4, r3, r5. r2 does not fit after r1, and r3 fills
    # the side exactly. r5 would go over.
    durations = {"r1": 1000, "r2": 1500, "r4": 500, "r3": 300, "r5": 100}
    adapter = CatalogAdapter(small_catalog(small_rows, durations))
    response = await run_service(
        small_side_a,
        "SAME_VIBE",
        1800,
        [adapter],
        vector_index,
        FeatureIndex.from_rows(small_rows),
    )
    assert set(ids_of(response)) == {"r1", "r4", "r3"}
    assert sum(e.track.duration_sec for e in response.side_b_tracks) == 1800


@pytest.mark.parametrize("max_side_sec", [60, 300, 900, 1800, 2700])
async def test_total_never_exceeds_capacity(
    max_side_sec, sample_rows, sample_indexes, sample_side_a
):
    vector_index, feature_index = sample_indexes
    adapter = CatalogAdapter(catalog_for(sample_rows))
    response = await run_service(
        sample_side_a, "SAME_VIBE", max_side_sec, [adapter], vector_index, feature_index
    )
    assert sum(e.track.duration_sec for e in response.side_b_tracks) <= max_side_sec
    if not response.side_b_tracks:
        assert response.reason == REASON_NO_PLAYABLE_MATCHES
    else:
        assert response.reason is None


async def test_fitting_uses_resolved_duration_not_dataset_duration(
    small_rows, small_side_a
):
    # Every resolved track lasts 700s, so only two fit in 1500s.
    vector_index = VectorIndex.from_rows(small_rows)
    adapter = CatalogAdapter(small_catalog(small_rows, {r: 700 for r in SMALL_TEMPOS}))
    response = await run_service(
        small_side_a,
        "SAME_VIBE",
        1500,
        [adapter],
        vector_index,
        FeatureIndex.from_rows(small_rows),
    )
    assert len(response.side_b_tracks) == 2


def resolved_item(row: DatasetRow, track_: Track) -> Resolved:
    return Resolved(candidate(row), track_)


def test_fit_tracks_drops_side_a_by_track_id_and_dedup_key():
    row = drow("x1")
    side_a = [
        playable(Source.DEEZER, "same_id", "Someone", "Another Song"),
        playable(Source.DEEZER, "k1", "Velvet Comet", "Glass Hours"),
    ]
    items = [
        # Same track_id as a Side A track.
        resolved_item(row, playable(Source.DEEZER, "same_id", "Else", "Other")),
        # Different id and title, same dedup_key as a Side A track.
        resolved_item(
            row, playable(Source.ITUNES, "k2", "velvet comet", "Glass Hours - Remastered 2011")
        ),
        resolved_item(row, playable(Source.DEEZER, "ok", "Fine", "Fine Song")),
    ]
    picked = fit_tracks(items, side_a, 1000)
    assert [p.track.track_id for p in picked] == ["dz_ok"]


def test_fit_tracks_drops_duplicates_within_side_b_by_id_and_key():
    row = drow("x1")
    items = [
        resolved_item(row, playable(Source.DEEZER, "1", "A", "Song")),
        resolved_item(row, playable(Source.DEEZER, "1", "A", "Song")),
        resolved_item(row, playable(Source.ITUNES, "2", "a", "Song (feat. B)")),
        resolved_item(row, playable(Source.DEEZER, "3", "A", "Other")),
    ]
    picked = fit_tracks(items, [], 1000)
    assert [p.track.track_id for p in picked] == ["dz_1", "dz_3"]


def test_fit_tracks_does_not_block_a_key_by_a_track_that_did_not_fit():
    row = drow("x1")
    items = [
        resolved_item(row, playable(Source.DEEZER, "1", "A", "Long", duration=900)),
        resolved_item(row, playable(Source.ITUNES, "2", "A", "Long", duration=100)),
    ]
    picked = fit_tracks(items, [], 500)
    assert [p.track.track_id for p in picked] == ["it_2"]


async def test_side_a_track_is_excluded_even_with_a_different_resolved_title(
    sample_rows, sample_indexes
):
    vector_index, feature_index = sample_indexes
    by_id = {r.dataset_id: r for r in sample_rows}
    # Dataset row ds3 is "Static Bloom (feat. Mira Voss)". Side A has the plain
    # title, which has the same dedup_key.
    side_a = [
        playable(Source.DEEZER, "a1", "Quartz Avenue", "Static Bloom",
                 audio_features=AudioFeatures(energy=0.9, valence=0.77, tempo=140)),
        as_track(by_id["ds14"]),
    ]
    assert dedup_key("Quartz Avenue", "Static Bloom") == dedup_key(
        by_id["ds3"].artist, by_id["ds3"].title
    )
    catalog = catalog_for(sample_rows)
    # The resolved version of ds3 has yet another title with the same key.
    catalog["Quartz Avenue Static Bloom (feat. Mira Voss)"] = [
        playable(Source.DEEZER, "ds3", "Quartz Avenue", "Static Bloom - Remastered 2011")
    ]
    adapter = CatalogAdapter(catalog)
    response = await run_service(
        side_a, "SAME_VIBE", 2700, [adapter], vector_index, feature_index
    )
    keys = {dedup_key(e.track.artist, e.track.title) for e in response.side_b_tracks}
    assert dedup_key("Quartz Avenue", "Static Bloom") not in keys
    assert "dz_ds3" not in {e.track.track_id for e in response.side_b_tracks}
    assert response.side_b_tracks


async def test_resolved_track_with_a_side_a_track_id_is_excluded(
    small_rows, small_side_a
):
    vector_index = VectorIndex.from_rows(small_rows)
    catalog = small_catalog(small_rows)
    # Side A holds a different title and artist under the id that r2 resolves to.
    side_a = [
        *small_side_a,
        playable(Source.DEEZER, "r2", "Totally", "Different", 200),
    ]
    response = await run_service(
        side_a,
        "SAME_VIBE",
        1800,
        [CatalogAdapter(catalog)],
        vector_index,
        FeatureIndex.from_rows(small_rows),
    )
    assert "r2" not in ids_of(response)
    assert set(ids_of(response)) == {"r1", "r3", "r4", "r5"}


@pytest.mark.parametrize("same_track_id", [False, True])
async def test_duplicates_within_side_b_are_dropped(same_track_id):
    # Two dataset rows with the same dedup_key resolve to the same song.
    rows = [
        drow("p1", artist="Marble Echo", title="Paper Moons", tempo=130.0),
        drow("p2", artist="Marble Echo", title="Paper Moons - Remastered 2011", tempo=131.0),
        drow("p3", artist="Other Band", title="Elsewhere", tempo=135.0),
    ]
    assert dedup_key(rows[0].artist, rows[0].title) == dedup_key(rows[1].artist, rows[1].title)
    catalog = {
        "Marble Echo Paper Moons": [
            playable(Source.DEEZER, "pm1", "Marble Echo", "Paper Moons")
        ],
        "Marble Echo Paper Moons - Remastered 2011": [
            playable(
                Source.DEEZER,
                "pm1" if same_track_id else "pm2",
                "Marble Echo",
                "Paper Moons (Remastered 2011)",
            )
        ],
        "Other Band Elsewhere": [playable(Source.DEEZER, "e", "Other Band", "Elsewhere")],
    }
    side_a = [track("Nobody", "Side A Song", features(0.5, 0.5, 130.0))]
    response = await run_service(
        side_a,
        "SAME_VIBE",
        1800,
        [CatalogAdapter(catalog)],
        VectorIndex.from_rows(rows),
        FeatureIndex.from_rows(rows),
    )
    titles = [e.track.title for e in response.side_b_tracks]
    assert sum("Paper Moons" in t for t in titles) == 1
    assert "dz_e" in {e.track.track_id for e in response.side_b_tracks}


# --- concurrency and deadline --------------------------------------------------------


async def test_concurrency_stays_at_five_or_fewer(
    sample_rows, sample_indexes, sample_side_a
):
    vector_index, feature_index = sample_indexes
    adapter = CatalogAdapter(catalog_for(sample_rows), delay=0.03)
    await run_service(
        sample_side_a, "SAME_VIBE", 2700, [adapter], vector_index, feature_index
    )
    assert adapter.calls > 5
    assert adapter.peak == 5
    assert adapter.current == 0


async def test_slow_adapter_gives_a_partial_result_within_the_deadline(
    sample_rows, sample_indexes, sample_side_a
):
    vector_index, feature_index = sample_indexes
    adapter = CatalogAdapter(catalog_for(sample_rows), delay=0.2)
    settings = with_deadline(0.5)
    started = time.monotonic()
    response = await run_service(
        sample_side_a,
        "SAME_VIBE",
        2700,
        [adapter],
        vector_index,
        feature_index,
        settings,
    )
    elapsed = time.monotonic() - started
    # Without a deadline, ~28 candidates in waves of 5 would take > 1s.
    assert elapsed < 0.5 + 0.3
    assert response.side_b_tracks
    assert response.reason is None
    assert adapter.calls < 28


async def test_pending_resolutions_are_cancelled_at_the_deadline(sample_rows):
    rows = sample_rows[:20]
    adapter = CatalogAdapter(catalog_for(rows), delay=0.2)
    started = time.monotonic()
    resolved, timed_out = await resolve(
        [candidate(r) for r in rows], [adapter], deadline=0.5
    )
    elapsed = time.monotonic() - started
    assert elapsed < 0.5 + 0.3
    assert 0 < len(resolved) < len(rows)
    assert timed_out == len(rows) - len(resolved)
    # The in-flight calls were cancelled, and the queued ones never started.
    assert adapter.cancelled >= 1
    assert adapter.calls < len(rows)
    assert adapter.current == 0
    calls = adapter.calls
    await asyncio.sleep(0.4)
    assert adapter.calls == calls
    assert adapter.current == 0


async def test_nothing_resolved_in_time_returns_no_playable_matches(
    small_rows, small_side_a
):
    adapter = CatalogAdapter(small_catalog(small_rows), delay=5.0)
    started = time.monotonic()
    response = await run_service(
        small_side_a,
        "SAME_VIBE",
        1800,
        [adapter],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
        with_deadline(0.3),
    )
    assert time.monotonic() - started < 1.0
    assert response.side_b_tracks == []
    assert response.reason == REASON_NO_PLAYABLE_MATCHES
    assert adapter.cancelled >= 1
    assert adapter.current == 0


def test_endpoint_returns_200_when_the_deadline_expires(
    make_client, small_rows, small_side_a
):
    adapter = CatalogAdapter(small_catalog(small_rows), delay=5.0)
    client = make_client(
        [adapter],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
        settings=with_deadline(0.3),
    )
    started = time.monotonic()
    response = client.post("/recommend-side-b", json=payload(small_side_a))
    assert time.monotonic() - started < 1.5
    assert response.status_code == 200
    assert response.json() == {
        "side_b_tracks": [],
        "reason": "no_playable_matches",
        "profile_match": pm(exact=1),
        "source_mix": {"live": 0, "catalog": 0},
        "fallback_reason": "live_disabled",
        "language_mix": {"in_pool": 0, "unknown": 0, "out_of_pool": 0},
        "language_fallback": False,
    }


# --- ordering, notes and enrichment -----------------------------------------------------


def suffix(note: str) -> tuple[float, float] | None:
    match = re.search(
        r"Smooth transition from (\d+) to (\d+) BPM\.(?: \(from our mood catalog\))?$", note
    )
    return (float(match.group(1)), float(match.group(2))) if match else None


async def test_notes_are_rebuilt_on_the_final_order(small_rows, small_side_a):
    response = await run_service(
        small_side_a,
        "SAME_VIBE",
        1800,
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    # The final order is the BPM-smoothed one, not the score order.
    assert ids_of(response) == SMOOTHED_ORDER
    assert SMOOTHED_ORDER != SCORE_ORDER
    tempos = [SMALL_TEMPOS[i] for i in SMOOTHED_ORDER]
    notes = [e.explainability_note for e in response.side_b_tracks]
    assert suffix(notes[0]) is None
    for position in range(1, len(notes)):
        previous, current = tempos[position - 1], tempos[position]
        if tempo_gap(previous, current) <= SMOOTH_TRANSITION_BPM:
            assert suffix(notes[position]) == (previous, current)
        else:
            assert suffix(notes[position]) is None
    # r2 follows r5 on the tape, not r1 (its predecessor in score order).
    assert suffix(notes[2]) == (65.0, 135.0)
    # r3 follows r4 with a 20 BPM jump: no suffix.
    assert suffix(notes[4]) is None


@pytest.mark.parametrize("intent", INTENTS)
async def test_note_suffix_refers_to_the_previous_track_on_the_tape(
    intent, enrichable_rows, sample_indexes, sample_side_a
):
    vector_index, feature_index = sample_indexes
    adapter = CatalogAdapter(catalog_for(enrichable_rows))
    response = await run_service(
        sample_side_a, intent, 2700, [adapter], vector_index, feature_index
    )
    entries = response.side_b_tracks
    assert len(entries) >= 3
    assert suffix(entries[0].explainability_note) is None
    for previous, current in zip(entries, entries[1:], strict=False):
        before = previous.track.audio_features.tempo
        after = current.track.audio_features.tempo
        found = suffix(current.explainability_note)
        if tempo_gap(before, after) <= SMOOTH_TRANSITION_BPM:
            assert found == (round(before), round(after))
        else:
            assert found is None


async def test_audio_features_are_enriched_on_returned_tracks(
    enrichable_rows, sample_indexes, sample_side_a
):
    vector_index, feature_index = sample_indexes
    catalog = catalog_for(enrichable_rows)
    assert all(
        t.audio_features is None for tracks in catalog.values() for t in tracks
    )
    response = await run_service(
        sample_side_a,
        "SAME_VIBE",
        1800,
        [CatalogAdapter(catalog)],
        vector_index,
        feature_index,
    )
    assert response.side_b_tracks
    for entry in response.side_b_tracks:
        row = feature_index.lookup(entry.track.artist, entry.track.title)
        assert row is not None
        assert entry.track.audio_features == AudioFeatures(
            energy=row.energy, valence=row.valence, tempo=row.tempo
        )


async def test_candidate_row_tempo_is_used_when_the_track_has_no_features(
    small_rows, small_side_a
):
    # An empty feature index leaves every resolved track without features.
    response = await run_service(
        small_side_a,
        "SAME_VIBE",
        1800,
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.empty(),
    )
    assert ids_of(response) == SMOOTHED_ORDER
    assert all(e.track.audio_features is None for e in response.side_b_tracks)
    notes = [e.explainability_note for e in response.side_b_tracks]
    assert suffix(notes[1]) == (130.0, 65.0)


async def test_resolved_track_tempo_wins_over_the_row_tempo(small_rows, small_side_a):
    catalog = small_catalog(small_rows)
    # r3 is 160 BPM in the dataset but 131 BPM on the resolved track.
    catalog["Artist r3 Title r3"] = [
        playable(
            Source.DEEZER,
            "r3",
            "Artist r3",
            "Title r3",
            audio_features=AudioFeatures(energy=0.5, valence=0.5, tempo=131.0),
        )
    ]
    response = await run_service(
        small_side_a,
        "SAME_VIBE",
        1800,
        [CatalogAdapter(catalog)],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.empty(),
    )
    assert ids_of(response)[:3] == ["r1", "r5", "r3"]


# --- reasons -------------------------------------------------------------------------------


def test_reason_insufficient_audio_features_only_for_unusable_tracks(
    make_client, small_rows
):
    # `Track` accepts blank strings, and a blank track says nothing at all.
    side_a = [track(" ", " ")]
    client = make_client(
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    response = client.post("/recommend-side-b", json=payload(side_a))
    assert response.status_code == 200
    assert response.json() == {
        "side_b_tracks": [],
        "reason": "insufficient_audio_features",
        "profile_match": pm(ignored=1),
        "source_mix": {"live": 0, "catalog": 0},
        "fallback_reason": "live_disabled",
        "language_mix": {"in_pool": 0, "unknown": 0, "out_of_pool": 0},
        "language_fallback": False,
    }


def test_unknown_tracks_get_a_side_b_instead_of_insufficient_audio_features(
    make_client, small_rows
):
    side_a = [track("Nobody", "Unknown Song")]
    client = make_client(
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    body = client.post("/recommend-side-b", json=payload(side_a)).json()
    assert body["reason"] is None
    assert body["side_b_tracks"]
    assert body["profile_match"] == pm(default=1)


def test_no_vector_index_and_no_live_gives_no_candidates_not_dataset_unavailable(
    make_client, small_rows, small_side_a
):
    # Live-only mode: without a dataset the catalog adapters are never asked to
    # resolve candidates, and there are no dataset candidates to resolve.
    adapter = CatalogAdapter(small_catalog(small_rows))
    client = make_client([adapter], None, FeatureIndex.from_rows(small_rows))
    response = client.post("/recommend-side-b", json=payload(small_side_a))
    assert response.status_code == 200
    assert response.json() == {
        "side_b_tracks": [],
        "reason": "no_candidates",
        "profile_match": pm(exact=1),
        "source_mix": {"live": 0, "catalog": 0},
        "fallback_reason": "live_disabled",
        "language_mix": {"in_pool": 0, "unknown": 0, "out_of_pool": 0},
        "language_fallback": False,
    }
    assert adapter.calls == 0


def test_reason_no_playable_matches_when_every_source_fails(
    make_client, small_rows, small_side_a
):
    settings = make_settings()
    routes = {
        host: status_response(500)
        for host in ("api.deezer.com", "itunes.apple.com", "api.audius.co")
    }
    mock = routed_client(routes)
    client = make_client(
        build_adapters(settings),
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
        settings=settings,
        client=mock,
    )
    response = client.post("/recommend-side-b", json=payload(small_side_a))
    assert response.status_code == 200
    assert response.json() == {
        "side_b_tracks": [],
        "reason": "no_playable_matches",
        "profile_match": pm(exact=1),
        "source_mix": {"live": 0, "catalog": 0},
        "fallback_reason": "live_error",
        "language_mix": {"in_pool": 0, "unknown": 0, "out_of_pool": 0},
        "language_fallback": False,
    }


def test_reason_no_playable_matches_when_every_adapter_raises(
    make_client, small_rows, small_side_a
):
    adapter = CatalogAdapter({}, fail=True)
    client = make_client(
        [adapter],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    response = client.post("/recommend-side-b", json=payload(small_side_a))
    assert response.status_code == 200
    assert response.json() == {
        "side_b_tracks": [],
        "reason": "no_playable_matches",
        "profile_match": pm(exact=1),
        "source_mix": {"live": 0, "catalog": 0},
        "fallback_reason": "live_disabled",
        "language_mix": {"in_pool": 0, "unknown": 0, "out_of_pool": 0},
        "language_fallback": False,
    }
    assert adapter.calls == len(small_rows)


def test_reason_no_playable_matches_when_only_near_misses_exist(
    make_client, small_rows, small_side_a
):
    catalog = {
        f"{r.artist} {r.title}": [playable(Source.DEEZER, r.dataset_id, r.artist, f"{r.title} 2")]
        for r in small_rows
    }
    client = make_client(
        [CatalogAdapter(catalog)],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    response = client.post("/recommend-side-b", json=payload(small_side_a))
    assert response.status_code == 200
    assert response.json() == {
        "side_b_tracks": [],
        "reason": "no_playable_matches",
        "profile_match": pm(exact=1),
        "source_mix": {"live": 0, "catalog": 0},
        "fallback_reason": "live_disabled",
        "language_mix": {"in_pool": 0, "unknown": 0, "out_of_pool": 0},
        "language_fallback": False,
    }


def test_reason_no_candidates_when_the_engine_returns_nothing(
    make_client, small_rows
):
    # Plot Twist needs a valence contrast of 0.3: every dataset row has 0.5.
    side_a = [track("Nobody", "Side A Song", features(0.5, 0.5, 130.0))]
    adapter = CatalogAdapter(small_catalog(small_rows))
    client = make_client(
        [adapter],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    response = client.post("/recommend-side-b", json=payload(side_a, "PLOT_TWIST"))
    assert response.status_code == 200
    assert response.json() == {
        "side_b_tracks": [],
        "reason": "no_candidates",
        "profile_match": pm(exact=1),
        "source_mix": {"live": 0, "catalog": 0},
        "fallback_reason": "live_disabled",
        "language_mix": {"in_pool": 0, "unknown": 0, "out_of_pool": 0},
        "language_fallback": False,
    }
    assert adapter.calls == 0


async def test_service_returns_no_candidates_without_resolving_anything(small_rows):
    side_a = [track("Nobody", "Side A Song", features(0.5, 0.5, 130.0))]
    adapter = CatalogAdapter(small_catalog(small_rows))
    response = await run_service(
        side_a,
        "PLOT_TWIST",
        1800,
        [adapter],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    assert response.side_b_tracks == []
    assert response.reason == REASON_NO_CANDIDATES
    assert adapter.calls == 0


def test_reason_is_null_when_the_list_is_not_empty(
    make_client, small_rows, small_side_a
):
    client = make_client(
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    body = client.post("/recommend-side-b", json=payload(small_side_a)).json()
    assert body["side_b_tracks"]
    assert body["reason"] is None


# --- profile match ---------------------------------------------------------------------------------


def partial_side_a(small_side_a) -> list[Track]:
    """3 tracks: one with its own features, two unknown to the dataset."""
    return [
        *small_side_a,
        track("Nobody", "Unknown One", n="2"),
        track("Nobody", "Unknown Two", n="3"),
    ]


def test_profile_match_for_a_partial_match(make_client, small_rows, small_side_a):
    side_a = partial_side_a(small_side_a)
    client = make_client(
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    body = client.post("/recommend-side-b", json=payload(side_a)).json()
    assert body["reason"] is None
    assert body["side_b_tracks"]
    assert body["profile_match"] == pm(exact=1, default=2)


def test_profile_match_counts_dataset_lookups_as_exact(
    make_client, sample_rows, sample_indexes
):
    vector_index, feature_index = sample_indexes
    by_id = {r.dataset_id: r for r in sample_rows}
    side_a = [
        as_track(by_id["ds1"]),
        as_track(by_id["ds14"]),
        track("Nobody", "Unknown One", n="2"),
    ]
    client = make_client([CatalogAdapter(catalog_for(sample_rows))], vector_index, feature_index)
    body = client.post("/recommend-side-b", json=payload(side_a)).json()
    assert body["profile_match"] == pm(exact=2, default=1)


def test_profile_match_without_a_dataset_counts_own_features_as_exact_only(
    make_client, small_rows, small_side_a
):
    # Side A: 1 track with features, 2 that the feature index knows. Without a
    # dataset the lookup is not used, so those two are `default` (the static prior).
    known = [as_track(small_rows[0]), as_track(small_rows[1])]
    client = make_client(
        [CatalogAdapter(small_catalog(small_rows))],
        None,
        FeatureIndex.from_rows(small_rows),
    )
    body = client.post("/recommend-side-b", json=payload([*small_side_a, *known])).json()
    assert body["reason"] == "no_candidates"
    assert body["profile_match"] == pm(exact=1, default=2)


def test_profile_match_for_insufficient_audio_features(make_client, small_rows):
    side_a = [track(" ", " ", n=str(i)) for i in range(3)]
    client = make_client(
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    body = client.post("/recommend-side-b", json=payload(side_a)).json()
    assert body["reason"] == "insufficient_audio_features"
    assert body["profile_match"] == pm(ignored=3)


def test_profile_match_for_no_candidates_and_no_playable_matches(
    make_client, small_rows, small_side_a
):
    side_a = partial_side_a(small_side_a)
    client = make_client(
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    twist = client.post("/recommend-side-b", json=payload(side_a, "PLOT_TWIST")).json()
    assert twist["reason"] == "no_candidates"
    assert twist["profile_match"] == pm(exact=1, default=2)

    client = make_client(
        [CatalogAdapter({})],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    nothing = client.post("/recommend-side-b", json=payload(side_a)).json()
    assert nothing["reason"] == "no_playable_matches"
    assert nothing["profile_match"] == pm(exact=1, default=2)


@pytest.mark.parametrize("mode", ["full", "partial", "none", "no_dataset", "no_candidates", "no_matches"])
def test_profile_match_always_adds_up_to_side_a(mode, make_client, small_rows, small_side_a):
    unknown = [track("Nobody", f"Unknown {i}", n=str(i)) for i in range(2, 5)]
    side_a = {
        "full": small_side_a * 2,
        "partial": [*small_side_a, *unknown],
        "none": unknown,
        "no_dataset": [*small_side_a, *unknown],
        "no_candidates": [*small_side_a, *unknown],
        "no_matches": small_side_a,
    }[mode]
    vector_index = None if mode == "no_dataset" else VectorIndex.from_rows(small_rows)
    adapter = CatalogAdapter({} if mode == "no_matches" else small_catalog(small_rows))
    client = make_client([adapter], vector_index, FeatureIndex.from_rows(small_rows))
    intent = "PLOT_TWIST" if mode == "no_candidates" else "SAME_VIBE"
    body = client.post("/recommend-side-b", json=payload(side_a, intent)).json()
    match = body["profile_match"]
    assert match["exact"] + match["estimated"] + match["ignored"] == len(side_a)
    assert sum(match["estimated_by"].values()) == match["estimated"]


def test_profile_match_is_part_of_the_response_model():
    from app.models.side_b import ProfileMatch, RecommendSideBResponse

    from app.models.side_b import EstimatedBy

    by = EstimatedBy(artist=1, genre=1, default=0)
    assert ProfileMatch(exact=2, estimated=2, ignored=1, estimated_by=by).model_dump() == pm(
        exact=2, artist=1, genre=1, ignored=1
    )
    with pytest.raises(ValueError):
        RecommendSideBResponse(side_b_tracks=[], reason=None)
    with pytest.raises(ValueError):
        ProfileMatch(exact=-1, estimated=2, ignored=0, estimated_by=by)
    with pytest.raises(ValueError):  # estimated_by must add up to estimated
        ProfileMatch(exact=0, estimated=3, ignored=0, estimated_by=by)
    with pytest.raises(ValueError):  # the old shape is gone
        ProfileMatch(matched=2, ignored=1)


# --- validation ----------------------------------------------------------------------------------


@pytest.fixture
def validation_client(make_client, small_rows):
    return make_client(
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )


def test_validation_empty_side_a_returns_422(validation_client):
    assert validation_client.post("/recommend-side-b", json=payload([])).status_code == 422


def test_validation_more_than_100_tracks_returns_422(validation_client, small_side_a):
    body = payload(small_side_a * 101)
    assert validation_client.post("/recommend-side-b", json=body).status_code == 422


@pytest.mark.parametrize("max_side_sec", [59, 2701, 0, -1, "abc", 90.5, None])
def test_validation_max_side_sec_out_of_range_returns_422(
    validation_client, small_side_a, max_side_sec
):
    body = payload(small_side_a)
    body["max_side_sec"] = max_side_sec
    assert validation_client.post("/recommend-side-b", json=body).status_code == 422


@pytest.mark.parametrize("intent", ["SAD_VIBES", "same_vibe", "", None])
def test_validation_unknown_intent_returns_422(validation_client, small_side_a, intent):
    body = payload(small_side_a)
    body["intent"] = intent
    assert validation_client.post("/recommend-side-b", json=body).status_code == 422


@pytest.mark.parametrize("missing", ["side_a_tracks", "intent", "max_side_sec"])
def test_validation_missing_field_returns_422(validation_client, small_side_a, missing):
    body = payload(small_side_a)
    del body[missing]
    assert validation_client.post("/recommend-side-b", json=body).status_code == 422


def test_validation_invalid_track_returns_422(validation_client, small_side_a):
    body = payload(small_side_a)
    body["side_a_tracks"][0]["track_id"] = "zz_1"
    assert validation_client.post("/recommend-side-b", json=body).status_code == 422


@pytest.mark.parametrize("max_side_sec", [60, 2700])
def test_validation_boundaries_are_accepted(validation_client, small_side_a, max_side_sec):
    body = payload(small_side_a, max_side_sec=max_side_sec)
    assert validation_client.post("/recommend-side-b", json=body).status_code == 200


def test_validation_100_tracks_is_accepted(validation_client, small_side_a):
    assert (
        validation_client.post("/recommend-side-b", json=payload(small_side_a * 100)).status_code
        == 200
    )


# --- engine off the event loop, logging -----------------------------------------------------------------


async def test_engine_runs_off_the_event_loop(monkeypatch, small_rows, small_side_a):
    from app.recommender import resolve as resolve_module

    threads: list[int] = []
    original = resolve_module.recommend_side_b

    def spy(*args, **kwargs):
        threads.append(threading.get_ident())
        return original(*args, **kwargs)

    monkeypatch.setattr(resolve_module, "recommend_side_b", spy)
    await run_service(
        small_side_a,
        "SAME_VIBE",
        1800,
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    assert len(threads) == 1
    assert threads[0] != threading.get_ident()


async def test_logs_only_counts(caplog, small_rows, small_side_a):
    caplog.set_level(logging.DEBUG)
    await run_service(
        small_side_a,
        "SAME_VIBE",
        1800,
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    messages = [r.getMessage() for r in caplog.records if r.name.endswith("resolve")]
    assert messages == [
        "side b: candidates=5 resolved=5 fitted=5 timed_out=0",
        "side b: intent=SAME_VIBE side_a=1 exact=1 estimated=0 "
        "(artist=0 genre=0 default=0) ignored=0 reason=none fitted=5 "
        "genres=none same=0 related=0 other=0 quota=none "
        "live=disabled pool=0 live_fitted=0 catalog_fitted=5 fallback=live_disabled "
        "cache_hits=0 live_requests=0 catalog=available "
        "languages=any lang_in=0 lang_unknown=5 lang_out=0",
    ]
    assert "http" not in caplog.text
    assert "Artist r1" not in caplog.text


SIDE_B_LINE = re.compile(
    r"^side b: intent=(\w+) side_a=(\d+) exact=(\d+) estimated=(\d+) "
    r"\(artist=(\d+) genre=(\d+) default=(\d+)\) ignored=(\d+) "
    r"reason=(\w+) fitted=(\d+) "
    r"genres=(none|[\w&-]+:\d\.\d\d(?:,[\w&-]+:\d\.\d\d){0,2}) "
    r"same=(\d+) related=(\d+) other=(\d+) "
    r"quota=(none|[\w&-]+:\d+(?:,[\w&-]+:\d+)*) "
    r"live=(enabled|disabled) pool=(\d+) live_fitted=(\d+) catalog_fitted=(\d+) "
    r"fallback=(\w+) cache_hits=(\d+) live_requests=(\d+) "
    r"catalog=(available|unavailable) "
    r"languages=(any|[a-z]{2}(?:,[a-z]{2}){0,11}) "
    r"lang_in=(\d+) lang_unknown=(\d+) lang_out=(\d+)$"
)


def side_b_lines(caplog) -> list[re.Match[str]]:
    lines = [r.getMessage() for r in caplog.records if r.name == "app.recommender.resolve"]
    return [m for line in lines if (m := SIDE_B_LINE.match(line))]


async def test_one_info_line_per_request_with_counts(caplog, small_rows, small_side_a):
    caplog.set_level(logging.INFO)
    side_a = [*small_side_a, track("Nobody", "Secret Title", n="2")]
    await run_service(
        side_a,
        "DEEP_CUT_DISCOVERY",
        1800,
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    (match,) = side_b_lines(caplog)
    assert match.groups() == (
        "DEEP_CUT_DISCOVERY", "2", "1", "1", "0", "0", "1", "0", "none", "5",
        "none", "0", "0", "0", "none", "disabled", "0", "0", "5", "live_disabled", "0", "0",
        "available", "any", "0", "5", "0",
    )
    record = next(r for r in caplog.records if SIDE_B_LINE.match(r.getMessage()))
    assert record.levelno == logging.INFO


@pytest.mark.parametrize(
    "case,expected_reason,counts",
    [
        ("insufficient", "insufficient_audio_features", (0, 0, 2)),
        ("no_dataset", "no_candidates", (1, 1, 0)),
        ("no_candidates", "no_candidates", (1, 1, 0)),
        ("no_matches", "no_playable_matches", (1, 1, 0)),
    ],
)
async def test_log_line_carries_the_reason(
    case, expected_reason, counts, caplog, small_rows, small_side_a
):
    caplog.set_level(logging.INFO)
    unknown = track("Nobody", "Unknown One", n="2")
    side_a = [track(" ", " ", n="2"), track(" ", " ", n="3")] if case == "insufficient" else [
        *small_side_a,
        unknown,
    ]
    vector_index = None if case == "no_dataset" else VectorIndex.from_rows(small_rows)
    await run_service(
        side_a,
        "PLOT_TWIST" if case == "no_candidates" else "SAME_VIBE",
        1800,
        [CatalogAdapter({} if case == "no_matches" else small_catalog(small_rows))],
        vector_index,
        FeatureIndex.from_rows(small_rows),
    )
    (match,) = side_b_lines(caplog)
    assert match.group(2) == str(len(side_a))
    assert (int(match.group(3)), int(match.group(4)), int(match.group(8))) == counts
    assert match.group(9) == expected_reason
    assert match.group(10) == "0"


async def test_log_line_has_no_titles_artists_or_urls(caplog, small_rows):
    caplog.set_level(logging.DEBUG)
    side_a = [
        playable(
            Source.DEEZER,
            "1",
            "Hidden Artist",
            "Hidden Title",
            audio_features=AudioFeatures(energy=0.5, valence=0.5, tempo=130.0),
        ),
        playable(Source.DEEZER, "2", "Other Artist", "Other Title"),
    ]
    await run_service(
        side_a,
        "SAME_VIBE",
        1800,
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    (match,) = side_b_lines(caplog)
    assert match.group(2, 3, 4, 8) == ("2", "1", "1", "0")
    for fragment in ("Hidden", "Other", "Artist r", "Title r", "http", "cdn.example.com"):
        assert fragment not in caplog.text


def test_endpoint_logs_one_line_per_request(caplog, make_client, small_rows, small_side_a):
    caplog.set_level(logging.INFO)
    client = make_client(
        [CatalogAdapter(small_catalog(small_rows))],
        VectorIndex.from_rows(small_rows),
        FeatureIndex.from_rows(small_rows),
    )
    for _ in range(2):
        assert client.post("/recommend-side-b", json=payload(small_side_a)).status_code == 200
    assert len(side_b_lines(caplog)) == 2
