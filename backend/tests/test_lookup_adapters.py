"""Per-adapter `lookup` (by native ID) for `POST /tracks/resolve`.

Deezer, iTunes and Audius fixtures are trimmed from live responses, with
signed tokens replaced by fake ones. The SoundCloud and Jamendo request and
response shapes are UNVERIFIED (no credentials): their tests only pin how the
adapters behave under the documented shape the code assumes.
"""

import copy

import httpx
import pytest
from helpers import json_response, load_fixture, make_settings, routed_client, status_response

from app.aggregator.adapters import ADAPTER_CLASSES
from app.aggregator.adapters.audius import AudiusAdapter
from app.aggregator.adapters.deezer import DeezerAdapter
from app.aggregator.adapters.itunes import ITunesAdapter
from app.aggregator.adapters.jamendo import JamendoAdapter
from app.aggregator.adapters.soundcloud import SoundCloudAdapter
from app.aggregator.base import LookupAdapter, SourceError
from app.models.track import PlaybackType, Source


async def lookup(adapter, host: str, handler, native_id: str):
    seen: list[httpx.Request] = []

    def record(request):
        seen.append(request)
        return handler(request)

    async with routed_client({host: record}) as client:
        track = await adapter.lookup(client, native_id)
    return track, seen[0]


def test_every_adapter_implements_the_lookup_protocol():
    settings = make_settings()
    assert all(isinstance(cls(settings), LookupAdapter) for cls in ADAPTER_CLASSES)


def test_search_only_object_is_not_a_lookup_adapter():
    class SearchOnly:
        source = Source.DEEZER

        async def search(self, client, query, limit):
            return []

    assert not isinstance(SearchOnly(), LookupAdapter)


# --- Deezer ---------------------------------------------------------------------


async def test_deezer_lookup_normalization():
    track, request = await lookup(
        DeezerAdapter(make_settings()),
        "api.deezer.com",
        json_response("deezer_lookup.json"),
        "3135556",
    )
    assert request.url.path == "/track/3135556"
    assert track is not None
    assert track.track_id == "dz_3135556"
    assert track.source is Source.DEEZER
    assert track.source_badge == "via Deezer"
    assert track.title == "Harder, Better, Faster, Stronger"
    assert track.artist == "Daft Punk"
    # Full length (226s), not the 30s preview.
    assert track.duration_sec == 226
    assert track.playback.type is PlaybackType.PREVIEW
    assert str(track.playback.url).startswith("https://cdnt-preview.dzcdn.net/")
    assert "250x250" in str(track.album_art_url)
    assert track.audio_features is None


async def test_deezer_lookup_unknown_id_is_none():
    def handler(request):
        # Live answer for an unknown ID: HTTP 200 with a `no data` error.
        return httpx.Response(
            200, json={"error": {"type": "DataException", "message": "no data", "code": 800}}
        )

    track, _ = await lookup(DeezerAdapter(make_settings()), "api.deezer.com", handler, "1")
    assert track is None


async def test_deezer_lookup_other_error_payload_raises():
    def handler(request):
        return httpx.Response(200, json={"error": {"type": "Exception", "code": 4}})

    with pytest.raises(SourceError):
        await lookup(DeezerAdapter(make_settings()), "api.deezer.com", handler, "1")


async def test_deezer_lookup_malformed_item_is_none():
    def handler(request):
        return httpx.Response(200, json={"id": 1, "title": "x"})

    track, _ = await lookup(DeezerAdapter(make_settings()), "api.deezer.com", handler, "1")
    assert track is None


@pytest.mark.parametrize("status", [401, 403, 429, 500])
async def test_deezer_lookup_http_error_raises(status):
    with pytest.raises(httpx.HTTPStatusError):
        await lookup(
            DeezerAdapter(make_settings()), "api.deezer.com", status_response(status), "1"
        )


async def test_deezer_lookup_encodes_the_native_id():
    _, request = await lookup(
        DeezerAdapter(make_settings()),
        "api.deezer.com",
        json_response("deezer_lookup.json"),
        "a/b?c",
    )
    assert request.url.raw_path == b"/track/a%2Fb%3Fc"


# --- iTunes ---------------------------------------------------------------------


async def test_itunes_lookup_normalization():
    track, request = await lookup(
        ITunesAdapter(make_settings()),
        "itunes.apple.com",
        json_response("itunes_lookup.json"),
        "697195462",
    )
    assert request.url.path == "/lookup"
    assert request.url.params["id"] == "697195462"
    assert track is not None
    assert track.track_id == "it_697195462"
    assert track.source_badge == "via iTunes"
    assert track.title == "One More Time"
    assert track.artist == "Daft Punk"
    # Full length (320s), not the 30s preview.
    assert track.duration_sec == 320
    assert track.playback.type is PlaybackType.PREVIEW
    assert str(track.playback.url).startswith("https://audio-ssl.itunes.apple.com/")
    assert track.tags == ["Dance"]


async def test_itunes_lookup_unknown_id_is_none():
    def handler(request):
        return httpx.Response(200, json={"resultCount": 0, "results": []})

    track, _ = await lookup(ITunesAdapter(make_settings()), "itunes.apple.com", handler, "1")
    assert track is None


async def test_itunes_lookup_non_track_result_is_none():
    def handler(request):
        # An artist ID answers with an artist wrapper that has no `trackId`.
        return httpx.Response(
            200,
            json={
                "resultCount": 1,
                "results": [{"wrapperType": "artist", "artistId": 1, "artistName": "x"}],
            },
        )

    track, _ = await lookup(ITunesAdapter(make_settings()), "itunes.apple.com", handler, "1")
    assert track is None


async def test_itunes_lookup_encodes_the_native_id_in_the_query():
    _, request = await lookup(
        ITunesAdapter(make_settings()),
        "itunes.apple.com",
        json_response("itunes_lookup.json"),
        "a&b=c",
    )
    assert request.url.params["id"] == "a&b=c"
    assert request.url.query == b"id=a%26b%3Dc"


@pytest.mark.parametrize("status", [401, 403, 429, 500])
async def test_itunes_lookup_http_error_raises(status):
    with pytest.raises(httpx.HTTPStatusError):
        await lookup(
            ITunesAdapter(make_settings()), "itunes.apple.com", status_response(status), "1"
        )


# --- Audius ---------------------------------------------------------------------


async def test_audius_lookup_normalization():
    track, request = await lookup(
        AudiusAdapter(make_settings()),
        "api.audius.co",
        json_response("audius_lookup.json"),
        "bVrd2zW",
    )
    assert request.url.path == "/v1/tracks/bVrd2zW"
    assert request.url.params["app_name"] == "mixtape-resurrection"
    assert track is not None
    assert track.track_id == "au_bVrd2zW"
    assert track.source_badge == "via Audius"
    assert track.title == "Daft Punk - One More Time (Sury Have Dubz Remix)"
    assert track.artist == "Sury Have Dubz"
    assert track.duration_sec == 332
    assert track.playback.type is PlaybackType.STREAM
    assert (
        str(track.playback.url)
        == "https://api.audius.co/v1/tracks/bVrd2zW/stream?app_name=mixtape-resurrection"
    )
    assert track.tags == ["Dubstep", "Energizing"]
    assert str(track.album_art_url).endswith("/480x480.jpg")


async def test_audius_lookup_not_streamable_has_no_url():
    payload = copy.deepcopy(load_fixture("audius_lookup.json"))
    payload["data"]["is_streamable"] = False

    track, _ = await lookup(
        AudiusAdapter(make_settings()),
        "api.audius.co",
        lambda request: httpx.Response(200, json=payload),
        "bVrd2zW",
    )
    assert track is not None
    assert track.playback.url is None


@pytest.mark.parametrize("data", [None, [], "x"])
async def test_audius_lookup_without_a_track_object_is_none(data):
    track, _ = await lookup(
        AudiusAdapter(make_settings()),
        "api.audius.co",
        lambda request: httpx.Response(200, json={"data": data}),
        "bVrd2zW",
    )
    assert track is None


@pytest.mark.parametrize("status", [400, 401, 403, 404, 429, 500])
async def test_audius_lookup_http_error_raises(status):
    with pytest.raises(httpx.HTTPStatusError):
        await lookup(
            AudiusAdapter(make_settings()), "api.audius.co", status_response(status), "x"
        )


async def test_audius_lookup_encodes_the_native_id():
    _, request = await lookup(
        AudiusAdapter(make_settings()),
        "api.audius.co",
        json_response("audius_lookup.json"),
        "a/b?c",
    )
    assert request.url.raw_path.startswith(b"/v1/tracks/a%2Fb%3Fc?")


# --- Jamendo (UNVERIFIED shape) ----------------------------------------------------


def jamendo_single(index: int = 0) -> dict:
    payload = copy.deepcopy(load_fixture("jamendo_tracks.json"))
    payload["results"] = [payload["results"][index]]
    payload["headers"]["results_count"] = 1
    return payload


async def test_jamendo_lookup_normalization():
    payload = jamendo_single()
    track, request = await lookup(
        JamendoAdapter(make_settings(jamendo_client_id="jam-secret")),
        "api.jamendo.com",
        lambda request: httpx.Response(200, json=payload),
        "1532190",
    )
    assert request.url.params["id"] == "1532190"
    assert track is not None
    assert track.track_id == "jm_1532190"
    assert track.source_badge == "via Jamendo"
    assert track.playback.type is PlaybackType.STREAM
    assert "jam-secret" not in str(track.model_dump(mode="json"))


async def test_jamendo_lookup_empty_results_is_none():
    payload = jamendo_single()
    payload["results"] = []
    track, _ = await lookup(
        JamendoAdapter(make_settings(jamendo_client_id="k")),
        "api.jamendo.com",
        lambda request: httpx.Response(200, json=payload),
        "1",
    )
    assert track is None


async def test_jamendo_lookup_failed_status_raises():
    payload = {"headers": {"status": "failed", "code": 5}, "results": []}
    with pytest.raises(SourceError):
        await lookup(
            JamendoAdapter(make_settings(jamendo_client_id="k")),
            "api.jamendo.com",
            lambda request: httpx.Response(200, json=payload),
            "1",
        )


async def test_jamendo_lookup_without_credentials_raises_before_any_request():
    async def handler(request):
        raise AssertionError("no request may be sent without credentials")

    async with routed_client({"api.jamendo.com": handler}) as client:
        with pytest.raises(SourceError):
            await JamendoAdapter(make_settings()).lookup(client, "1")


# --- SoundCloud (UNVERIFIED shape) ---------------------------------------------------


async def test_soundcloud_lookup_normalization():
    payload = load_fixture("soundcloud_tracks.json")[0]
    track, request = await lookup(
        SoundCloudAdapter(make_settings(soundcloud_client_id="sc-secret")),
        "api.soundcloud.com",
        lambda request: httpx.Response(200, json=payload),
        "9847123",
    )
    assert request.url.path == "/tracks/9847123"
    assert track is not None
    assert track.track_id == "sc_9847123"
    assert track.source_badge == "via SoundCloud"
    assert str(track.playback.url) == "https://api.soundcloud.com/tracks/9847123/stream"
    assert "sc-secret" not in str(track.model_dump(mode="json"))


async def test_soundcloud_lookup_encodes_the_native_id():
    payload = load_fixture("soundcloud_tracks.json")[0]
    _, request = await lookup(
        SoundCloudAdapter(make_settings(soundcloud_client_id="k")),
        "api.soundcloud.com",
        lambda request: httpx.Response(200, json=payload),
        "a/b?c",
    )
    assert request.url.raw_path.startswith(b"/tracks/a%2Fb%3Fc?")


async def test_soundcloud_lookup_http_404_raises():
    with pytest.raises(httpx.HTTPStatusError):
        await lookup(
            SoundCloudAdapter(make_settings(soundcloud_client_id="k")),
            "api.soundcloud.com",
            status_response(404),
            "1",
        )


async def test_soundcloud_lookup_without_credentials_raises_before_any_request():
    async def handler(request):
        raise AssertionError("no request may be sent without credentials")

    async with routed_client({"api.soundcloud.com": handler}) as client:
        with pytest.raises(SourceError):
            await SoundCloudAdapter(make_settings()).lookup(client, "1")
