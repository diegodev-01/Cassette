"""Normalized `Track` contract shared by every source adapter.

See `.kiro/steering/architecture.md` ("Base Track Contract").
"""

from enum import StrEnum

from pydantic import (
    BaseModel,
    Field,
    HttpUrl,
    computed_field,
    model_validator,
)


class Source(StrEnum):
    """Display values of the `source` field."""

    SOUNDCLOUD = "SoundCloud"
    SPOTIFY = "Spotify"
    DEEZER = "Deezer"
    ITUNES = "iTunes"
    JAMENDO = "Jamendo"
    AUDIUS = "Audius"
    DATASET = "Dataset"


class PlaybackType(StrEnum):
    STREAM = "stream"
    PREVIEW = "preview"
    EMBED = "embed"
    EXTERNAL_ONLY = "external_only"


# Fixed, lowercase `track_id` prefixes.
SOURCE_PREFIX: dict[Source, str] = {
    Source.SOUNDCLOUD: "sc",
    Source.SPOTIFY: "sp",
    Source.DEEZER: "dz",
    Source.ITUNES: "it",
    Source.JAMENDO: "jm",
    Source.AUDIUS: "au",
    Source.DATASET: "ds",
}
_PREFIX_SOURCE: dict[str, Source] = {p: s for s, p in SOURCE_PREFIX.items()}

# Shape accepted on the wire (`POST /tracks/resolve`, share payloads):
# `^(sc|sp|dz|it|jm|au|ds)_[A-Za-z0-9]{1,64}$`. Written without Python-only
# syntax so Pydantic's Rust regex engine accepts it, and `$` never matches
# before a trailing newline there.
TRACK_ID_PATTERN = "^(" + "|".join(SOURCE_PREFIX.values()) + ")_[A-Za-z0-9]{1,64}$"


def make_track_id(source: Source, native_id: str | int) -> str:
    """Build `<prefix>_<native_id>` for `source`."""
    native = str(native_id)
    if not native:
        raise ValueError("native_id must not be empty")
    return f"{SOURCE_PREFIX[Source(source)]}_{native}"


def parse_track_id(track_id: str) -> tuple[Source, str]:
    """Split `track_id` on the first `_` into (source, native_id)."""
    prefix, sep, native = track_id.partition("_")
    if not sep or not native:
        raise ValueError(f"invalid track_id: {track_id!r}")
    try:
        return _PREFIX_SOURCE[prefix], native
    except KeyError:
        raise ValueError(f"unknown track_id prefix: {prefix!r}") from None


class Playback(BaseModel):
    type: PlaybackType
    url: HttpUrl | None = None


class AudioFeatures(BaseModel):
    energy: float = Field(ge=0, le=1)
    valence: float = Field(ge=0, le=1)
    tempo: float = Field(gt=0)


class Track(BaseModel):
    track_id: str
    source: Source
    title: str = Field(min_length=1)
    artist: str = Field(min_length=1)
    album_art_url: HttpUrl | None = None
    # Full track length in seconds, never the preview length.
    duration_sec: int = Field(gt=0)
    playback: Playback
    tags: list[str] = Field(default_factory=list)
    # Null until Phase 2 dataset enrichment.
    audio_features: AudioFeatures | None = None

    @computed_field  # type: ignore[prop-decorator]
    @property
    def source_badge(self) -> str:
        return f"via {self.source.value}"

    @model_validator(mode="after")
    def _track_id_matches_source(self) -> "Track":
        prefix_source, _ = parse_track_id(self.track_id)
        if prefix_source is not self.source:
            raise ValueError("track_id prefix does not match source")
        return self
