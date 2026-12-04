"""Shared builders for the proportional genre quota tests."""

from app.dataset import DatasetRow, FeatureIndex
from app.models.track import (
    AudioFeatures,
    Playback,
    PlaybackType,
    Source,
    Track,
    make_track_id,
)
from app.recommender import VectorIndex
from app.recommender.engine import Intent, SideBResult, recommend_side_b


def track(
    artist: str,
    title: str,
    tags: list[str] | None = None,
    features: AudioFeatures | None = None,
) -> Track:
    return Track(
        track_id=make_track_id(Source.DEEZER, f"{artist}-{title}".replace(" ", "")),
        source=Source.DEEZER,
        title=title,
        artist=artist,
        duration_sec=200,
        playback=Playback(type=PlaybackType.PREVIEW, url="https://cdn.example.com/a.mp3"),
        tags=tags or [],
        audio_features=features,
    )


def feats(energy: float = 0.8, valence: float = 0.4, tempo: float = 130.0) -> AudioFeatures:
    return AudioFeatures(energy=energy, valence=valence, tempo=tempo)


def row(
    dataset_id: str,
    tags: list[str],
    artist: str | None = None,
    energy: float = 0.8,
    valence: float = 0.4,
    tempo: float = 130.0,
    **overrides,
) -> DatasetRow:
    data = {
        "dataset_id": dataset_id,
        "artist": artist or f"Artist {dataset_id}",
        "title": f"Title {dataset_id}",
        "energy": energy,
        "valence": valence,
        "tempo": tempo,
        "danceability": 0.5,
        "tags": tags,
    }
    data.update(overrides)
    return DatasetRow(**data)


def run(
    side_a: list[Track],
    intent: Intent,
    rows: list[DatasetRow],
    limit: int = 20,
    smooth: bool = False,
) -> SideBResult:
    return recommend_side_b(
        side_a,
        intent,
        VectorIndex.from_rows(rows),
        FeatureIndex.from_rows(rows),
        limit=limit,
        smooth=smooth,
    )


def ids(result: SideBResult) -> list[str]:
    return [e.row.dataset_id for e in result.entries]


def single_genre_rows() -> list[DatasetRow]:
    """Metal rows (one artist has three), related rock rows and unrelated pop rows."""
    rows: list[DatasetRow] = []
    for i in range(10):
        artist = "Metal A" if i < 3 else f"Metal {chr(ord('B') + i)}"
        rows.append(
            row(
                f"m{i:02d}",
                ["metal"],
                artist=artist,
                energy=0.9 - 0.01 * i,
                valence=0.3 + 0.02 * i,
                tempo=140.0 - i,
                popularity=10 + 7 * i,
            )
        )
    for i in range(6):
        rows.append(
            row(
                f"r{i:02d}",
                ["rock"],
                energy=0.8 - 0.02 * i,
                valence=0.4 + 0.03 * i,
                tempo=125.0 + i,
                popularity=30 + 5 * i,
            )
        )
    for i in range(6):
        rows.append(
            row(
                f"p{i:02d}",
                ["pop"],
                energy=0.7 - 0.02 * i,
                valence=0.6 + 0.03 * i,
                tempo=115.0 + i,
                popularity=50 + 5 * i,
            )
        )
    return rows


def single_genre_side_a() -> list[Track]:
    return [track("Side Artist", "Side Song", ["Metal"], feats(0.9, 0.3, 140.0))]
