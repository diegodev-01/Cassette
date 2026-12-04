"""Credited artists of a multi-artist string.

A track's `artist` often lists several credits: "Dua Lipa & Elton John",
"Drake feat. Rihanna", "Mark Ronson, Bruno Mars". The separators are `,`, `&`,
` x `, `feat.`, `ft.` and `featuring`. Used to compare artists strictly (Deep
Cut) and for the artist-estimate fallback. The `dedup_key` of a track is never
changed by it.
"""

import re

_ARTIST_SEPARATOR = re.compile(
    r"\s*(?:,|&|\s[x×]\s|\bfeat\b\.?|\bft\b\.?|\bfeaturing\b)\s*",
    re.IGNORECASE,
)
_ARTIST_EDGE = " \t([{)]}"


def credited_artists(artist: str) -> list[str]:
    """Every credited artist of `artist`, in order, without blanks."""
    parts = (part.strip(_ARTIST_EDGE) for part in _ARTIST_SEPARATOR.split(artist))
    return [part for part in parts if part]


def first_artist(artist: str) -> str:
    """The first credited artist of a multi-artist string ("" when none)."""
    first = _ARTIST_SEPARATOR.split(artist, maxsplit=1)[0]
    return first.strip(_ARTIST_EDGE)
