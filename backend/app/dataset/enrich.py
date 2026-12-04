"""Fill `Track.audio_features` and `tags` from the dataset index."""

from collections.abc import Iterable, Sequence

from pydantic import ValidationError

from app.dataset.index import FeatureIndex
from app.dataset.schema import DatasetRow
from app.models.track import AudioFeatures, Track


def merge_tags(existing: Iterable[str], extra: Iterable[str]) -> list[str]:
    """Existing tags first, then `extra`; case-insensitive dedup, order kept."""
    seen: set[str] = set()
    merged: list[str] = []
    for tag in (*existing, *extra):
        folded = tag.casefold()
        if folded not in seen:
            seen.add(folded)
            merged.append(tag)
    return merged


def _enrich_one(track: Track, row: DatasetRow) -> Track:
    try:
        features = AudioFeatures(
            energy=row.energy, valence=row.valence, tempo=row.tempo
        )
    except ValidationError:
        return track
    return track.model_copy(
        update={
            "audio_features": features,
            "tags": merge_tags(track.tags, row.tags),
        }
    )


def enrich_tracks(tracks: Sequence[Track], index: FeatureIndex) -> list[Track]:
    """Return `tracks` with dataset features added where they are missing.

    Pure: inputs are never mutated. A track is replaced by an enriched copy
    only when its `audio_features` is None and the index has an unambiguous
    match. Features that are already set are never overwritten, and a track
    whose features fail validation is returned unchanged.
    """
    enriched: list[Track] = []
    for track in tracks:
        if track.audio_features is None:
            row = index.lookup(track.artist, track.title)
            if row is not None:
                track = _enrich_one(track, row)
        enriched.append(track)
    return enriched
