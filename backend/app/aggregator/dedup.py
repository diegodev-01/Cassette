"""Deduplication and interleaving of results from several sources."""

import re
import unicodedata
from collections.abc import Mapping, Sequence

from app.models.track import PlaybackType, Source, Track

# Highest priority first.
SOURCE_PRIORITY: tuple[Source, ...] = (
    Source.SOUNDCLOUD,
    Source.SPOTIFY,
    Source.DEEZER,
    Source.ITUNES,
    Source.JAMENDO,
    Source.AUDIUS,
    Source.DATASET,
)

_FEAT_SUFFIX = re.compile(
    r"\s*[\(\[]\s*(?:feat|ft|featuring)\b[^\)\]]*[\)\]]\s*$", re.IGNORECASE
)
_REMASTER_DASH_SUFFIX = re.compile(
    r"\s+-\s+(?:\d{4}\s+)?(?:digital\s+)?remaster.*$", re.IGNORECASE
)
_REMASTER_PAREN_SUFFIX = re.compile(
    r"\s*[\(\[]\s*(?:\d{4}\s+)?(?:digital\s+)?remaster[^\)\]]*[\)\]]\s*$",
    re.IGNORECASE,
)


def _strip_suffixes(title: str) -> str:
    previous = None
    while previous != title:
        previous = title
        for pattern in (_FEAT_SUFFIX, _REMASTER_DASH_SUFFIX, _REMASTER_PAREN_SUFFIX):
            title = pattern.sub("", title)
    return title


def _squash(text: str) -> str:
    """Casefold and drop whitespace and punctuation/symbol characters."""
    text = unicodedata.normalize("NFKC", text).casefold()
    return "".join(
        ch
        for ch in text
        if not ch.isspace() and unicodedata.category(ch)[0] not in ("P", "S")
    )


def dedup_key(artist: str, title: str) -> tuple[str, str]:
    """Normalized (artist, title) used to detect the same song across sources."""
    return _squash(artist), _squash(_strip_suffixes(title))


_PLAYABLE_TYPES = frozenset({PlaybackType.STREAM, PlaybackType.PREVIEW})


def is_playable(track: Track) -> bool:
    """Only stream/preview tracks with a URL are playable; embed is not."""
    return (
        track.playback.type in _PLAYABLE_TYPES and track.playback.url is not None
    )


def merge_results(
    results: Mapping[Source, Sequence[Track]], limit: int
) -> list[Track]:
    """Filter, dedup (higher-priority source wins), interleave and cap.

    Each source keeps its relevance order. Survivors are interleaved
    round-robin, visiting sources in priority order.
    """
    seen: set[tuple[str, str]] = set()
    survivors: list[list[Track]] = []
    for source in SOURCE_PRIORITY:
        kept: list[Track] = []
        for track in results.get(source, ()):
            if not is_playable(track):
                continue
            key = dedup_key(track.artist, track.title)
            if key in seen:
                continue
            seen.add(key)
            kept.append(track)
        survivors.append(kept)

    merged: list[Track] = []
    depth = max((len(s) for s in survivors), default=0)
    for rank in range(depth):
        for kept in survivors:
            if rank < len(kept):
                merged.append(kept[rank])
                if len(merged) >= limit:
                    return merged
    return merged
