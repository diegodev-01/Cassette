import re

import pytest
from pydantic import ValidationError

from app.models.track import (
    TRACK_ID_PATTERN,
    AudioFeatures,
    Playback,
    PlaybackType,
    Source,
    Track,
    make_track_id,
    parse_track_id,
)

FIELDS = {
    "track_id",
    "source",
    "source_badge",
    "title",
    "artist",
    "album_art_url",
    "duration_sec",
    "playback",
    "tags",
    "audio_features",
}


def make_track(**overrides) -> Track:
    data = {
        "track_id": "dz_3135556",
        "source": Source.DEEZER,
        "title": "Harder, Better, Faster, Stronger",
        "artist": "Daft Punk",
        "album_art_url": "https://cdn.example.com/cover.jpg",
        "duration_sec": 224,
        "playback": Playback(
            type=PlaybackType.PREVIEW, url="https://cdn.example.com/p.mp3"
        ),
        "tags": ["Dance"],
        "audio_features": AudioFeatures(energy=0.9, valence=0.6, tempo=123.0),
    }
    data.update(overrides)
    return Track(**data)


def test_all_contract_fields_are_serialized():
    dumped = make_track().model_dump(mode="json")
    assert set(dumped) == FIELDS
    assert dumped["source"] == "Deezer"
    assert dumped["source_badge"] == "via Deezer"
    assert dumped["playback"] == {
        "type": "preview",
        "url": "https://cdn.example.com/p.mp3",
    }
    assert dumped["audio_features"] == {"energy": 0.9, "valence": 0.6, "tempo": 123.0}
    assert dumped["duration_sec"] == 224


def test_source_display_values():
    assert [s.value for s in Source] == [
        "SoundCloud",
        "Spotify",
        "Deezer",
        "iTunes",
        "Jamendo",
        "Audius",
        "Dataset",
    ]


def test_playback_type_values_are_lowercase():
    assert [p.value for p in PlaybackType] == [
        "stream",
        "preview",
        "embed",
        "external_only",
    ]


@pytest.mark.parametrize(
    "source,prefix",
    [
        (Source.SOUNDCLOUD, "via SoundCloud"),
        (Source.ITUNES, "via iTunes"),
        (Source.DATASET, "via Dataset"),
    ],
)
def test_badge_is_derived_from_source(source, prefix):
    track = make_track(track_id=make_track_id(source, "1"), source=source)
    assert track.source_badge == prefix


def test_badge_in_input_is_ignored():
    track = Track.model_validate(
        {**make_track().model_dump(mode="json"), "source_badge": "via Nowhere"}
    )
    assert track.source_badge == "via Deezer"


def test_audio_features_and_optionals_can_be_null():
    track = make_track(audio_features=None, album_art_url=None)
    dumped = track.model_dump(mode="json")
    assert dumped["audio_features"] is None
    assert dumped["album_art_url"] is None
    assert make_track().tags == ["Dance"]
    assert make_track(tags=[]).tags == []


def test_playback_url_can_be_null():
    assert Playback(type=PlaybackType.EXTERNAL_ONLY).url is None


@pytest.mark.parametrize("duration", [0, -1])
def test_non_positive_duration_rejected(duration):
    with pytest.raises(ValidationError):
        make_track(duration_sec=duration)


@pytest.mark.parametrize(
    "features",
    [
        {"energy": 1.1, "valence": 0.5, "tempo": 120},
        {"energy": -0.1, "valence": 0.5, "tempo": 120},
        {"energy": 0.5, "valence": 1.5, "tempo": 120},
        {"energy": 0.5, "valence": 0.5, "tempo": 0},
    ],
)
def test_invalid_audio_features_rejected(features):
    with pytest.raises(ValidationError):
        AudioFeatures(**features)


def test_invalid_url_rejected():
    with pytest.raises(ValidationError):
        make_track(album_art_url="not a url")


def test_track_id_must_match_source():
    with pytest.raises(ValidationError):
        make_track(track_id="sc_123", source=Source.DEEZER)


@pytest.mark.parametrize("source", list(Source))
def test_track_id_round_trip(source):
    track_id = make_track_id(source, 42)
    assert parse_track_id(track_id) == (source, "42")


def test_track_id_examples():
    assert make_track_id(Source.DEEZER, 3135556) == "dz_3135556"
    assert make_track_id(Source.SOUNDCLOUD, "9847123") == "sc_9847123"


def test_parse_splits_on_first_underscore():
    assert parse_track_id("au_ab_cd_e") == (Source.AUDIUS, "ab_cd_e")


@pytest.mark.parametrize("bad", ["", "dz", "dz_", "xx_123", "DZ_1", "_1"])
def test_parse_rejects_invalid(bad):
    with pytest.raises(ValueError):
        parse_track_id(bad)


def test_make_rejects_empty_native_id():
    with pytest.raises(ValueError):
        make_track_id(Source.DEEZER, "")


@pytest.mark.parametrize(
    "value", ["dz_1", "sc_9847123", "au_bVrd2zW", "ds_" + "a" * 64, "sp_0"]
)
def test_track_id_pattern_accepts_valid_ids(value):
    assert re.fullmatch(TRACK_ID_PATTERN, value)


@pytest.mark.parametrize(
    "value", ["", "dz_", "xx_1", "DZ_1", "dz-1", "dz_a b", "dz_1\n", "dz_" + "a" * 65, "dz_é"]
)
def test_track_id_pattern_rejects_invalid_ids(value):
    assert not re.fullmatch(TRACK_ID_PATTERN, value)
