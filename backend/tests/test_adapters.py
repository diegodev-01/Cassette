import httpx
import pytest
from pydantic import SecretStr

from app.aggregator.adapters import build_adapters
from app.aggregator.adapters.audius import AudiusAdapter
from app.aggregator.adapters.deezer import DeezerAdapter
from app.aggregator.adapters.itunes import ITunesAdapter
from app.aggregator.adapters.jamendo import JamendoAdapter
from app.aggregator.adapters.soundcloud import SoundCloudAdapter
from app.aggregator.base import SourceError
from app.models.track import PlaybackType, Source

from helpers import json_response, make_settings, routed_client


async def run(adapter, host: str, fixture: str, limit: int = 20):
    seen: list[httpx.Request] = []
    handler = json_response(fixture)

    def record(request):
        seen.append(request)
        return handler(request)

    async with routed_client({host: record}) as client:
        tracks = await adapter.search(client, "daft punk", limit)
    return tracks, seen[0]


async def test_deezer_normalization():
    tracks, request = await run(
        DeezerAdapter(make_settings()), "api.deezer.com", "deezer_search.json"
    )
    # The third fixture item is malformed and skipped individually.
    assert [t.track_id for t in tracks] == ["dz_67238732", "dz_3135556"]
    first = tracks[0]
    assert first.source is Source.DEEZER
    assert first.source_badge == "via Deezer"
    assert first.title == "Instant Crush (feat. Julian Casablancas)"
    assert first.artist == "Daft Punk"
    # Full length (337s), not the 30s preview.
    assert first.duration_sec == 337
    assert first.playback.type is PlaybackType.PREVIEW
    assert str(first.playback.url).startswith("https://cdnt-preview.dzcdn.net/")
    assert "250x250" in str(first.album_art_url)
    assert first.audio_features is None
    assert request.url.params["q"] == "daft punk"
    assert request.url.params["limit"] == "20"
    # Empty preview becomes a null URL (discarded later by the aggregator).
    assert tracks[1].playback.url is None


async def test_deezer_error_payload_raises():
    async def handler(request):
        return httpx.Response(200, json={"error": {"type": "Exception", "code": 4}})

    async with routed_client({"api.deezer.com": handler}) as client:
        with pytest.raises(SourceError):
            await DeezerAdapter(make_settings()).search(client, "x", 5)


async def test_itunes_normalization():
    tracks, request = await run(
        ITunesAdapter(make_settings()), "itunes.apple.com", "itunes_search.json"
    )
    assert [t.track_id for t in tracks] == ["it_697195462"]
    track = tracks[0]
    assert track.source_badge == "via iTunes"
    assert track.title == "One More Time"
    # trackTimeMillis 320357 -> full length in seconds, not the preview.
    assert track.duration_sec == 320
    assert track.playback.type is PlaybackType.PREVIEW
    assert str(track.playback.url).startswith("https://audio-ssl.itunes.apple.com/")
    assert track.tags == ["Dance"]
    assert request.url.params["media"] == "music"
    assert request.url.params["entity"] == "song"
    assert request.url.params["term"] == "daft punk"


async def test_audius_normalization():
    settings = make_settings(audius_app_name="my-app")
    tracks, request = await run(
        AudiusAdapter(settings), "api.audius.co", "audius_search.json"
    )
    assert request.url.path == "/v1/tracks/search"
    assert request.url.params["query"] == "daft punk"
    assert request.url.params["app_name"] == "my-app"
    first, gated = tracks
    assert first.track_id == "au_bVrd2zW"
    assert first.source_badge == "via Audius"
    assert first.artist == "Sury Have"
    assert first.duration_sec == 332
    assert first.playback.type is PlaybackType.STREAM
    assert (
        str(first.playback.url)
        == "https://api.audius.co/v1/tracks/bVrd2zW/stream?app_name=my-app"
    )
    assert first.tags == ["Dubstep", "Energizing"]
    assert str(first.album_art_url).endswith("480x480.jpg")
    # Not streamable: no URL, so the aggregator discards it.
    assert gated.playback.url is None
    assert gated.tags == ["Electronic"]


async def test_jamendo_normalization():
    settings = make_settings(jamendo_client_id="jam-secret")
    tracks, request = await run(
        JamendoAdapter(settings), "api.jamendo.com", "jamendo_tracks.json"
    )
    assert request.url.path == "/v3.0/tracks/"
    assert request.url.params["client_id"] == "jam-secret"
    first, no_audio = tracks
    assert first.track_id == "jm_1532190"
    assert first.source_badge == "via Jamendo"
    assert first.duration_sec == 187
    assert first.playback.type is PlaybackType.STREAM
    assert "trackid=1532190" in str(first.playback.url)
    assert first.tags == ["electronic", "ambient", "chill"]
    assert no_audio.playback.url is None


async def test_jamendo_failed_status_raises():
    async def handler(request):
        return httpx.Response(200, json={"headers": {"status": "failed", "code": 5}})

    async with routed_client({"api.jamendo.com": handler}) as client:
        with pytest.raises(SourceError):
            await JamendoAdapter(make_settings(jamendo_client_id="k")).search(
                client, "x", 5
            )


async def test_soundcloud_normalization_never_leaks_client_id():
    settings = make_settings(soundcloud_client_id="sc-secret")
    tracks, request = await run(
        SoundCloudAdapter(settings), "api.soundcloud.com", "soundcloud_tracks.json"
    )
    assert request.url.params["client_id"] == "sc-secret"
    # The track whose API response has no usable stream is still returned by
    # the adapter (url None); the aggregator is what discards it.
    first, preview_only = tracks
    assert first.track_id == "sc_9847123"
    assert first.source_badge == "via SoundCloud"
    assert first.artist == "Neon Dreams"
    assert first.duration_sec == 215
    assert first.playback.type is PlaybackType.STREAM
    assert str(first.playback.url) == "https://api.soundcloud.com/tracks/9847123/stream"
    assert "sc-secret" not in first.model_dump_json()
    assert first.tags == ["Synthwave", "retro", "night drive", "80s"]
    assert preview_only.playback.url is None


def test_credential_gated_adapters_disabled_without_credentials():
    settings = make_settings()
    assert not SoundCloudAdapter.enabled(settings)
    assert not JamendoAdapter.enabled(settings)
    sources = {a.source for a in build_adapters(settings)}
    assert sources == {Source.DEEZER, Source.ITUNES, Source.AUDIUS}


def test_credential_gated_adapters_enabled_with_credentials():
    settings = make_settings(
        soundcloud_client_id=SecretStr("a"), jamendo_client_id=SecretStr("b")
    )
    sources = {a.source for a in build_adapters(settings)}
    assert sources == {
        Source.SOUNDCLOUD,
        Source.DEEZER,
        Source.ITUNES,
        Source.JAMENDO,
        Source.AUDIUS,
    }
