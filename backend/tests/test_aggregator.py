import asyncio
import logging
import time
from typing import ClassVar

import httpx
import pytest
from helpers import json_response, make_settings, routed_client, status_response
from pydantic import SecretStr

from app.aggregator import aggregate
from app.aggregator.adapters import build_adapters
from app.aggregator.dedup import dedup_key, is_playable
from app.models.track import (
    Playback,
    PlaybackType,
    Source,
    Track,
    make_track_id,
)

ALL_OK = {
    "api.deezer.com": json_response("deezer_search.json"),
    "itunes.apple.com": json_response("itunes_search.json"),
    "api.audius.co": json_response("audius_search.json"),
}


def track(
    source: Source,
    native: str,
    title: str,
    artist: str = "Artist",
    url: str | None = "https://cdn.example.com/a.mp3",
    ptype: PlaybackType = PlaybackType.STREAM,
) -> Track:
    return Track(
        track_id=make_track_id(source, native),
        source=source,
        title=title,
        artist=artist,
        duration_sec=200,
        playback=Playback(type=ptype, url=url),
    )


class FakeAdapter:
    source: ClassVar[Source]

    def __init__(self, source: Source, tracks: list[Track]) -> None:
        self.source = source
        self._tracks = tracks

    @classmethod
    def enabled(cls, settings) -> bool:
        return True

    async def search(self, client, query, limit):
        return self._tracks


async def run_all(routes, limit=50, settings=None, **settings_kwargs):
    settings = settings or make_settings(**settings_kwargs)
    async with routed_client(routes) as client:
        return await aggregate(
            build_adapters(settings),
            client,
            "daft punk",
            limit,
            settings.source_timeout_sec,
        )


async def test_all_sources_merge_and_discard_unplayable():
    tracks = await run_all(ALL_OK)
    ids = [t.track_id for t in tracks]
    # Unplayable (no preview/stream URL) ones are gone.
    assert ids == ["dz_67238732", "it_697195462", "au_bVrd2zW"]
    assert [t.source_badge for t in tracks] == [
        "via Deezer",
        "via iTunes",
        "via Audius",
    ]


@pytest.mark.parametrize("status", [401, 403, 429, 500])
async def test_failing_source_is_skipped_others_return(status):
    routes = {**ALL_OK, "api.deezer.com": status_response(status)}
    tracks = await run_all(routes)
    assert {t.source for t in tracks} == {Source.ITUNES, Source.AUDIUS}


@pytest.mark.parametrize("failing", ["api.deezer.com", "itunes.apple.com", "api.audius.co"])
async def test_each_source_can_fail_alone(failing):
    tracks = await run_all({**ALL_OK, failing: status_response(401)})
    assert len(tracks) == 2


async def test_timeout_is_skipped_others_return():
    async def slow(request):
        await asyncio.sleep(5)
        return httpx.Response(200, json={"data": []})

    started = time.monotonic()
    tracks = await run_all(
        {**ALL_OK, "api.deezer.com": slow}, source_timeout_sec=1.5
    )
    elapsed = time.monotonic() - started
    assert {t.source for t in tracks} == {Source.ITUNES, Source.AUDIUS}
    assert 1.4 <= elapsed < 2.5


async def test_network_error_and_bad_json_are_skipped():
    def boom(request):
        raise httpx.ConnectError("down", request=request)

    def garbage(request):
        return httpx.Response(200, content=b"<html>not json</html>")

    tracks = await run_all(
        {**ALL_OK, "api.deezer.com": boom, "itunes.apple.com": garbage}
    )
    assert {t.source for t in tracks} == {Source.AUDIUS}


async def test_unexpected_shape_is_skipped():
    def wrong(request):
        return httpx.Response(200, json={"unexpected": True})

    tracks = await run_all({**ALL_OK, "api.deezer.com": wrong})
    assert {t.source for t in tracks} == {Source.ITUNES, Source.AUDIUS}


async def test_all_sources_failing_returns_empty_list():
    routes = {host: status_response(500) for host in ALL_OK}
    assert await run_all(routes) == []


async def test_sources_run_in_parallel():
    async def slow_deezer(request):
        await asyncio.sleep(1)
        return httpx.Response(200, json=json_deezer)

    async def slow_itunes(request):
        await asyncio.sleep(1)
        return httpx.Response(200, json=json_itunes)

    from helpers import load_fixture

    json_deezer = load_fixture("deezer_search.json")
    json_itunes = load_fixture("itunes_search.json")
    started = time.monotonic()
    tracks = await run_all(
        {**ALL_OK, "api.deezer.com": slow_deezer, "itunes.apple.com": slow_itunes}
    )
    elapsed = time.monotonic() - started
    assert {t.source for t in tracks} == {Source.DEEZER, Source.ITUNES, Source.AUDIUS}
    assert elapsed < 1.6  # sequential would take >= 2s


async def test_unconfigured_sources_are_not_queried():
    requested: set[str] = set()

    def record(request):
        requested.add(request.url.host)
        return httpx.Response(500)

    hosts = ["api.soundcloud.com", "api.jamendo.com", *ALL_OK]
    await run_all({h: record for h in hosts})
    assert requested == set(ALL_OK)


async def test_credentialed_sources_are_queried_when_configured():
    routes = {
        **ALL_OK,
        "api.soundcloud.com": json_response("soundcloud_tracks.json"),
        "api.jamendo.com": json_response("jamendo_tracks.json"),
    }
    tracks = await run_all(
        routes,
        soundcloud_client_id=SecretStr("sc-secret"),
        jamendo_client_id=SecretStr("jam-secret"),
    )
    # SoundCloud first, then interleaved by priority; unplayable items dropped.
    assert [t.source for t in tracks] == [
        Source.SOUNDCLOUD,
        Source.DEEZER,
        Source.ITUNES,
        Source.JAMENDO,
        Source.AUDIUS,
    ]


async def test_external_only_and_missing_url_are_discarded():
    adapters = [
        FakeAdapter(
            Source.DEEZER,
            [
                track(Source.DEEZER, "1", "Ext", ptype=PlaybackType.EXTERNAL_ONLY),
                track(Source.DEEZER, "2", "NoUrl", url=None),
                track(Source.DEEZER, "3", "Ext2", ptype=PlaybackType.EXTERNAL_ONLY, url=None),
                track(Source.DEEZER, "4", "Fine"),
            ],
        )
    ]
    async with routed_client({}) as client:
        tracks = await aggregate(adapters, client, "q", 20, 1.75)
    assert [t.title for t in tracks] == ["Fine"]


async def test_embed_is_discarded_even_with_url():
    adapters = [
        FakeAdapter(
            Source.DEEZER,
            [
                track(Source.DEEZER, "1", "Embedded", ptype=PlaybackType.EMBED),
                track(Source.DEEZER, "2", "Streamed", ptype=PlaybackType.STREAM),
                track(Source.DEEZER, "3", "Previewed", ptype=PlaybackType.PREVIEW),
            ],
        )
    ]
    async with routed_client({}) as client:
        tracks = await aggregate(adapters, client, "q", 20, 1.75)
    assert [t.title for t in tracks] == ["Streamed", "Previewed"]


async def test_discarded_embed_does_not_shadow_playable_duplicate():
    adapters = [
        FakeAdapter(
            Source.DEEZER,
            [track(Source.DEEZER, "1", "Song", "The Band", ptype=PlaybackType.EMBED)],
        ),
        FakeAdapter(Source.ITUNES, [track(Source.ITUNES, "2", "Song", "The Band")]),
    ]
    async with routed_client({}) as client:
        tracks = await aggregate(adapters, client, "q", 20, 1.75)
    assert [t.track_id for t in tracks] == ["it_2"]


@pytest.mark.parametrize(
    "ptype,url,expected",
    [
        (PlaybackType.STREAM, "https://cdn.example.com/a.mp3", True),
        (PlaybackType.PREVIEW, "https://cdn.example.com/a.mp3", True),
        (PlaybackType.EMBED, "https://cdn.example.com/a", False),
        (PlaybackType.EXTERNAL_ONLY, "https://cdn.example.com/a", False),
        (PlaybackType.STREAM, None, False),
        (PlaybackType.PREVIEW, None, False),
        (PlaybackType.EMBED, None, False),
    ],
)
def test_is_playable_only_stream_or_preview_with_url(ptype, url, expected):
    assert is_playable(track(Source.DEEZER, "1", "T", ptype=ptype, url=url)) is expected


async def test_dedup_keeps_higher_priority_source():
    adapters = [
        FakeAdapter(Source.AUDIUS, [track(Source.AUDIUS, "a", "Song", "The Band")]),
        FakeAdapter(Source.ITUNES, [track(Source.ITUNES, "1", "SONG (feat. X)", "the band")]),
        FakeAdapter(
            Source.DEEZER,
            [track(Source.DEEZER, "9", "Other"), track(Source.DEEZER, "2", "Song - Remastered 2011", "The  Band!")],
        ),
    ]
    async with routed_client({}) as client:
        tracks = await aggregate(adapters, client, "q", 20, 1.75)
    kept = {t.track_id for t in tracks}
    assert "dz_2" in kept
    assert "it_1" not in kept
    assert "au_a" not in kept
    assert len(tracks) == 2


async def test_unplayable_higher_priority_does_not_shadow_playable_duplicate():
    adapters = [
        FakeAdapter(
            Source.DEEZER,
            [track(Source.DEEZER, "1", "Song", "The Band", url=None)],
        ),
        FakeAdapter(
            Source.ITUNES,
            [track(Source.ITUNES, "2", "Song", "The Band")],
        ),
    ]
    async with routed_client({}) as client:
        tracks = await aggregate(adapters, client, "q", 20, 1.75)
    assert [t.track_id for t in tracks] == ["it_2"]


@pytest.mark.parametrize("status", [401, 403, 429])
@pytest.mark.parametrize("failing", ["api.soundcloud.com", "api.jamendo.com"])
async def test_credentialed_source_http_error_is_skipped_silently(
    failing, status, caplog
):
    caplog.set_level(logging.DEBUG)
    routes = {
        **ALL_OK,
        "api.soundcloud.com": json_response("soundcloud_tracks.json"),
        "api.jamendo.com": json_response("jamendo_tracks.json"),
        failing: status_response(status),
    }
    tracks = await run_all(
        routes,
        soundcloud_client_id=SecretStr("sc-secret"),
        jamendo_client_id=SecretStr("jam-secret"),
    )
    failed = Source.SOUNDCLOUD if failing == "api.soundcloud.com" else Source.JAMENDO
    sources = {t.source for t in tracks}
    assert failed not in sources
    assert {Source.DEEZER, Source.ITUNES, Source.AUDIUS} <= sources
    assert len(sources) == 4  # the other credentialed source still answers
    assert "sc-secret" not in caplog.text
    assert "jam-secret" not in caplog.text


async def test_interleave_by_priority_preserves_source_order_and_caps():
    adapters = [
        FakeAdapter(Source.AUDIUS, [track(Source.AUDIUS, str(i), f"A{i}") for i in range(3)]),
        FakeAdapter(Source.DEEZER, [track(Source.DEEZER, str(i), f"D{i}") for i in range(3)]),
        FakeAdapter(Source.ITUNES, [track(Source.ITUNES, str(i), f"I{i}") for i in range(1)]),
    ]
    async with routed_client({}) as client:
        everything = await aggregate(adapters, client, "q", 50, 1.75)
        capped = await aggregate(adapters, client, "q", 4, 1.75)
    assert [t.title for t in everything] == ["D0", "I0", "A0", "D1", "A1", "D2", "A2"]
    assert [t.title for t in capped] == ["D0", "I0", "A0", "D1"]


@pytest.mark.parametrize(
    "a,b",
    [
        (("Daft Punk", "One More Time"), ("daft punk", "ONE MORE TIME")),
        (("Daft Punk", "One More Time"), ("Daft  Punk", "One-More Time!")),
        (("A", "Song (feat. Someone)"), ("A", "Song")),
        (("A", "Song [ft. Someone]"), ("A", "Song")),
        (("A", "Song - Remastered 2011"), ("A", "Song")),
        (("A", "Song - 2011 Remaster"), ("A", "Song")),
        (("A", "Song (Remastered)"), ("A", "Song")),
        (("A", "Song (feat. B) - Remastered"), ("A", "Song")),
    ],
)
def test_dedup_key_equivalences(a, b):
    assert dedup_key(*a) == dedup_key(*b)


def test_dedup_key_distinguishes_different_songs():
    assert dedup_key("A", "Song") != dedup_key("A", "Song 2")
    assert dedup_key("A", "Song") != dedup_key("B", "Song")
    assert dedup_key("A", "Song (Live)") != dedup_key("A", "Song")


async def test_skip_log_has_no_url_or_credentials(caplog):
    import app.main  # noqa: F401 - silences the httpx request logger at import

    caplog.set_level(logging.DEBUG)
    settings = make_settings(soundcloud_client_id=SecretStr("sc-secret"))

    def boom(request):
        raise httpx.ConnectError("failed", request=request)

    routes = {"api.soundcloud.com": boom, "api.deezer.com": status_response(429)}
    await run_all(routes, settings=settings)
    assert "SoundCloud" in caplog.text
    assert "Deezer" in caplog.text
    assert "sc-secret" not in caplog.text
    assert "client_id" not in caplog.text
    assert "https://" not in caplog.text
