"""Build the local audio-features dataset (`local/dataset.csv`) from public APIs.

Run from `backend/`::

    .venv/bin/python -m scripts.build_dataset            # writes local/dataset.csv
    .venv/bin/python -m scripts.build_dataset --dry-run  # fetch + summary only

WHAT IS REAL AND WHAT IS ESTIMATED
----------------------------------
Neither Deezer nor Audius publishes energy, valence or danceability. This
script therefore writes:

* REAL metadata: artist, title, duration, genre label, BPM (``tempo``), and
  popularity derived from Deezer ``rank`` / Audius ``play_count``.
* HEURISTIC ESTIMATES, not measurements: ``energy``, ``valence`` and
  ``danceability``. They are deterministic functions of genre priors, tempo,
  Deezer ``gain`` (a loudness proxy), Audius ``mood`` and Audius
  ``musical_key`` mode (major/minor). Quality is far below audio analysis:
  expect genre-level structure and little track-level signal. They are good
  enough to exercise Side B (similarity, contrast, BPM ordering) locally.

Every row carries a ``feature_source`` column that records this provenance,
for example ``tempo:deezer_bpm;energy:heuristic;valence:heuristic;
danceability:heuristic;popularity:deezer_rank;model:heuristic_v1``. The
loader ignores extra columns. The run summary repeats the warning.

Spotify and Spotify-derived data are never used.

FIELDS CHECKED LIVE (see the report that accompanied this script)
-----------------------------------------------------------------
* Deezer ``/chart/{genre_id}/tracks``: id, title, artist.name, duration,
  rank, explicit_lyrics. No BPM, no genre per track (the genre is the chart's).
* Deezer ``/track/{id}``: adds ``bpm`` (``0`` for about 70 percent of chart tracks in the first run),
  ``gain`` (dB, higher means louder: per-genre medians in the first run
  were about -15 for classical and jazz, about -8.5 for metal and hip-hop), ``readable``. No genre. The genre list is
  localised (names depend on the caller), so genres are matched by ID.
* Audius ``/v1/tracks/trending``: genre, mood (nullable), play_count,
  favorite_count, duration, ``bpm`` (present for about 98 percent of tracks),
  ``musical_key`` (e.g. ``E minor``), ``user.name``.

TEMPO WHEN BPM IS MISSING
-------------------------
Default ``--tempo-fallback skip``: a track without a real BPM is dropped. BPM
is the only measured audio quantity here, and Side B uses it for similarity
and for ordering. A per-genre default (``--tempo-fallback genre-default``)
would give every BPM-less track in a genre the same tempo, which fakes
clusters. The cost of skipping is about 70 percent of the Deezer chart tracks, paid
in extra ``/track`` requests (about 3 per accepted row), not in diversity (tracks are tried in a
hash-spread order, not by popularity).

HEURISTICS
----------
All tables are named constants below (``GENRE_PRIORS``, ``MOOD_*_DELTA``,
``MODE_VALENCE_DELTA``, weights, ranges). Each feature is a weighted mean of
its available terms, plus additive deltas, plus a deterministic jitter, then
clipped to [0, 1]. The jitter is derived from ``sha256(track_id:feature)`` and
is at most ``JITTER_MAX`` (0.03) in either direction, so two rows never share
an identical vector. There is no randomness: the same API data gives the same
file.

DOUBLE-TIME TEMPO CORRECTION
----------------------------
Deezer (and sometimes Audius) report the BPM at double time for many slow
songs, for example "Careless Whisper" at 152.6 instead of about 76. Without
audio there is no exact fix, so `correct_double_time` applies a heuristic. Each
genre in ``GENRE_PRIORS`` has a plausible ``GENRE_BPM_RANGE`` (calibrated on
the first generated dataset: slow genres cap near 130-140, fast ones go wider).
A BPM above the range whose half is inside it is halved. A BPM below the range
whose double is inside it is doubled. At most one correction is applied, and
then the 60-200 fold runs. The correction happens before any heuristic sees the
tempo, and it is recorded in ``feature_source`` (``tempo:deezer_bpm_halved``,
``tempo:audius_bpm_doubled``). Known limit: a genuinely fast track in a slow
genre (a fast samba tagged jazz) gets halved, and the genre is only the
chart's or the uploader's label. No loudness or other second signal is used,
because Deezer ``gain`` is not stored in the CSV and could not be validated
offline.

DURATION FILTER
---------------
Tracks longer than ``MAX_DURATION_SEC`` (1200 s, override with
``--max-duration``) are skipped and counted in the summary. They are mixes,
DJ sets or podcasts, and they would not fit a tape side as a single song.

POPULARITY
----------
``round(100 * (ln(1 + x) - ln(1 + min)) / (ln(1 + max) - ln(1 + min)))`` with
``x`` = Deezer ``rank`` or Audius ``play_count``. Min and max are taken over
the fetched candidates of that source, so each source is scaled separately and
the value is relative to this dataset, not an absolute measure.

POLITENESS
----------
Deezer: at most 40 requests per 5 seconds (its limit is about 50), counting
retries. At most 5 requests in flight per source. Every request has a timeout.
Retries with exponential backoff on 429, 5xx, transport errors and Deezer's
in-body quota error (code 4). A track whose request finally fails is skipped.
Preview/stream URLs and signed tokens are never stored, and URLs are never
logged with their query string.

DEEZER API TERMS
----------------
The output is metadata for local testing only (``backend/local/`` is
gitignored). Do not publish or redistribute it.
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import hashlib
import logging
import math
import os
import shutil
import statistics
import sys
import tempfile
import time
from collections import Counter, defaultdict, deque
from collections.abc import Awaitable, Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TypeVar
from urllib.parse import urlsplit

import httpx
from pydantic import ValidationError

from app.aggregator.dedup import dedup_key
from app.dataset import DatasetRow, FeatureIndex, load_dataset

log = logging.getLogger("build_dataset")

T = TypeVar("T")

# --------------------------------------------------------------------------
# Output format
# --------------------------------------------------------------------------

CSV_COLUMNS: tuple[str, ...] = (
    "track_id",
    "artist",
    "title",
    "energy",
    "valence",
    "tempo",
    "danceability",
    "tags",
    "duration_sec",
    "popularity",
    "feature_source",
)
TAG_SEPARATOR = "|"
DEFAULT_OUT = "local/dataset.csv"
MANUAL_BACKUP_NAME = "dataset.manual.csv"
HEURISTIC_MODEL = "heuristic_v1"

# --------------------------------------------------------------------------
# Sources, genres and plan
# --------------------------------------------------------------------------

USER_AGENT = (
    "mixtape-resurrection-dataset-builder/0.1 "
    "(local prototype; metadata only; contact: project maintainer)"
)
APP_NAME = "mixtape-resurrection"
DEEZER_API = "https://api.deezer.com"
AUDIUS_API = "https://api.audius.co"

# Deezer genre IDs are matched against `/genre`; the names there are localised.
DEEZER_GENRES: dict[int, str] = {
    132: "pop",
    152: "rock",
    85: "alternative",
    106: "electronic",
    116: "hip-hop",
    165: "r&b",
    129: "jazz",
    98: "classical",
    144: "reggae",
    197: "latin",
    464: "metal",
    466: "folk",
}
# Audius trending `genre` parameter -> canonical lowercase label.
AUDIUS_GENRES: dict[str, str] = {
    "Electronic": "electronic",
    "Hip-Hop/Rap": "hip-hop",
    "Rock": "rock",
    "Pop": "pop",
    "Jazz": "jazz",
    "Ambient": "ambient",
    "R&B/Soul": "r&b",
    "Reggae": "reggae",
    "Latin": "latin",
    "Acoustic": "acoustic",
    "Alternative": "alternative",
    "Folk": "folk",
}

DEEZER_SHARE = 0.75
# Collect slightly more than the target to absorb dedup and validation losses.
OVERSAMPLE = 1.1
MAX_TRACKS_PER_ARTIST = 3
# Deezer caps a genre chart at 300 tracks; only about 30 percent of them have a BPM.
CHART_LIMIT = 300
AUDIUS_TRENDING_LIMIT = 100
# Tracks longer than this are mixes, DJ sets and podcasts, not songs for a tape side.
MAX_DURATION_SEC = 1200

# --------------------------------------------------------------------------
# Politeness
# --------------------------------------------------------------------------

DEEZER_MAX_CALLS = 40
DEEZER_WINDOW_SEC = 5.0
CONCURRENCY = 5
REQUEST_TIMEOUT_SEC = 10.0
MAX_RETRIES = 4
BACKOFF_BASE_SEC = 1.0
BACKOFF_CAP_SEC = 30.0
DEEZER_QUOTA_ERROR_CODE = 4

# --------------------------------------------------------------------------
# Tempo
# --------------------------------------------------------------------------

TEMPO_MIN = 60.0
TEMPO_MAX = 200.0
# Raw BPM outside this range is bad data, not a half/double-time outlier.
BPM_PLAUSIBLE = (20.0, 400.0)

# --------------------------------------------------------------------------
# Heuristic tables (estimates, not measurements)
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class GenrePrior:
    energy: float
    valence: float
    danceability: float
    tempo: float  # typical BPM, used only by `--tempo-fallback genre-default`


# Rough, hand-set priors from general knowledge of each genre.
GENRE_PRIORS: dict[str, GenrePrior] = {
    "pop": GenrePrior(0.70, 0.62, 0.70, 118),
    "rock": GenrePrior(0.78, 0.50, 0.50, 125),
    "alternative": GenrePrior(0.65, 0.42, 0.52, 120),
    "electronic": GenrePrior(0.80, 0.52, 0.72, 126),
    "hip-hop": GenrePrior(0.68, 0.50, 0.78, 92),
    "r&b": GenrePrior(0.55, 0.55, 0.68, 98),
    "jazz": GenrePrior(0.38, 0.55, 0.50, 115),
    "classical": GenrePrior(0.18, 0.35, 0.25, 100),
    "reggae": GenrePrior(0.55, 0.75, 0.75, 85),
    "latin": GenrePrior(0.72, 0.75, 0.78, 100),
    "metal": GenrePrior(0.92, 0.28, 0.38, 140),
    "folk": GenrePrior(0.35, 0.48, 0.42, 105),
    "ambient": GenrePrior(0.15, 0.30, 0.22, 90),
    "acoustic": GenrePrior(0.30, 0.50, 0.45, 100),
}
DEFAULT_PRIOR = GenrePrior(0.50, 0.50, 0.50, 110)

# Plausible (low, high) BPM per genre, inclusive, used by `correct_double_time`.
# Calibrated on the tempo distribution of the first generated dataset. Every
# range lies inside [TEMPO_MIN, TEMPO_MAX], so a corrected value never needs the fold.
GENRE_BPM_RANGE: dict[str, tuple[float, float]] = {
    "pop": (70.0, 150.0),
    "rock": (70.0, 170.0),
    "alternative": (70.0, 165.0),
    "electronic": (75.0, 180.0),
    "hip-hop": (65.0, 165.0),
    "r&b": (60.0, 135.0),
    "jazz": (60.0, 140.0),
    "classical": (60.0, 160.0),
    "reggae": (60.0, 130.0),
    "latin": (70.0, 180.0),
    "metal": (65.0, 190.0),
    "folk": (60.0, 140.0),
    "ambient": (60.0, 130.0),
    "acoustic": (60.0, 140.0),
}

# Audius `mood` -> additive delta (energy, valence). Keys are lowercase.
MOOD_ENERGY_DELTA: dict[str, float] = {
    "energizing": 0.15,
    "aggressive": 0.18,
    "upbeat": 0.10,
    "excited": 0.14,
    "fiery": 0.14,
    "rowdy": 0.14,
    "defiant": 0.10,
    "empowering": 0.10,
    "gritty": 0.06,
    "stirring": 0.05,
    "melancholy": -0.10,
    "peaceful": -0.15,
    "romantic": -0.05,
    "sentimental": -0.08,
    "tender": -0.12,
    "easygoing": -0.08,
    "cool": -0.03,
    "sensual": -0.03,
    "brooding": -0.02,
    "yearning": -0.05,
    "sophisticated": -0.02,
    "serious": 0.0,
    "other": 0.0,
}
MOOD_VALENCE_DELTA: dict[str, float] = {
    "energizing": 0.10,
    "aggressive": -0.12,
    "upbeat": 0.18,
    "excited": 0.16,
    "fiery": 0.0,
    "rowdy": 0.05,
    "defiant": -0.08,
    "empowering": 0.10,
    "gritty": -0.10,
    "stirring": 0.0,
    "melancholy": -0.20,
    "peaceful": 0.05,
    "romantic": 0.10,
    "sentimental": -0.05,
    "tender": 0.05,
    "easygoing": 0.10,
    "cool": 0.03,
    "sensual": 0.04,
    "brooding": -0.18,
    "yearning": -0.12,
    "sophisticated": 0.0,
    "serious": -0.10,
    "other": 0.0,
}
# Audius `musical_key` mode -> additive valence delta.
MODE_VALENCE_DELTA: dict[str, float] = {"major": 0.06, "minor": -0.06}

# Term weights. Each feature is a weighted mean of the terms it has.
ENERGY_WEIGHTS = {"prior": 0.5, "tempo": 0.2, "loudness": 0.3}
VALENCE_WEIGHTS = {"prior": 0.8, "tempo": 0.2}
DANCE_WEIGHTS = {"prior": 0.6, "tempo": 0.4}

# tempo term for energy and valence: linear from 0 at TEMPO_LOW to 1 at TEMPO_HIGH.
TEMPO_LOW = 70.0
TEMPO_HIGH = 170.0
# danceability tempo term: triangular peak at DANCE_TEMPO_PEAK, 0 at +-DANCE_TEMPO_SPAN.
DANCE_TEMPO_PEAK = 115.0
DANCE_TEMPO_SPAN = 60.0
# Deezer `gain` (dB) -> loudness term: GAIN_QUIET maps to 0, GAIN_LOUD to 1.
GAIN_QUIET = -16.0
GAIN_LOUD = -5.0
GAIN_PLAUSIBLE = (-40.0, 5.0)

JITTER_MAX = 0.03

# --------------------------------------------------------------------------
# Pure helpers: tempo
# --------------------------------------------------------------------------


def clip01(value: float) -> float:
    return max(0.0, min(1.0, value))


def fold_tempo(bpm: float) -> float:
    """Fold a half- or double-time outlier into [TEMPO_MIN, TEMPO_MAX]."""
    while bpm < TEMPO_MIN:
        bpm *= 2
    while bpm > TEMPO_MAX:
        bpm /= 2
    return bpm


def correct_double_time(bpm: float, genre: str) -> tuple[float, str | None]:
    """Halve or double a BPM that sits outside the genre's plausible range.

    Returns `(bpm, None)` when the value is inside the range, the genre has no
    range, or the corrected value would still be outside it. At most one
    correction is applied. It is a heuristic: without audio there is no way to
    know the true beat, so a genuinely fast track in a slow genre gets halved.
    """
    bounds = GENRE_BPM_RANGE.get(genre)
    if bounds is None:
        return bpm, None
    low, high = bounds
    if bpm > high and low <= bpm / 2 <= high:
        return bpm / 2, "halved"
    if bpm < low and low <= bpm * 2 <= high:
        return bpm * 2, "doubled"
    return bpm, None


@dataclass(frozen=True)
class TempoResult:
    tempo: float
    # e.g. deezer_bpm, deezer_bpm_halved, audius_bpm_doubled, audius_bpm_folded,
    # genre_default
    tag: str


def resolve_tempo(
    raw_bpm: Any, genre: str, *, source: str, fallback: str = "skip"
) -> TempoResult | None:
    """Real BPM, else the fallback, else None.

    A real BPM first gets the genre-range half/double correction (at most
    one), then the 60-200 fold. `fallback` is `skip` (return None) or
    `genre-default`.
    """
    bpm = _as_float(raw_bpm)
    if bpm is not None and BPM_PLAUSIBLE[0] <= bpm <= BPM_PLAUSIBLE[1]:
        corrected, correction = correct_double_time(bpm, genre)
        folded = fold_tempo(corrected)
        tag = f"{source}_bpm"
        if correction:
            tag += f"_{correction}"
        if folded != corrected:
            tag += "_folded"
        return TempoResult(round(folded, 1), tag)
    if fallback == "genre-default":
        return TempoResult(float(prior_for(genre).tempo), "genre_default")
    return None


def prior_for(genre: str) -> GenrePrior:
    return GENRE_PRIORS.get(genre, DEFAULT_PRIOR)


def _as_float(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(value) else None


# --------------------------------------------------------------------------
# Pure helpers: heuristic features
# --------------------------------------------------------------------------


def jitter(track_id: str, feature: str) -> float:
    """Deterministic offset in [-JITTER_MAX, +JITTER_MAX] from a hash."""
    digest = hashlib.sha256(f"{track_id}:{feature}".encode()).digest()
    unit = int.from_bytes(digest[:8], "big") / (2**64 - 1)
    return (unit * 2 - 1) * JITTER_MAX


def tempo_term(tempo: float) -> float:
    return clip01((tempo - TEMPO_LOW) / (TEMPO_HIGH - TEMPO_LOW))


def dance_tempo_term(tempo: float) -> float:
    return clip01(1 - abs(tempo - DANCE_TEMPO_PEAK) / DANCE_TEMPO_SPAN)


def loudness_term(gain: float | None) -> float | None:
    """Deezer `gain` as a 0-1 loudness proxy, or None when unusable."""
    value = _as_float(gain)
    if value is None or not (GAIN_PLAUSIBLE[0] <= value <= GAIN_PLAUSIBLE[1]):
        return None
    return clip01((value - GAIN_QUIET) / (GAIN_LOUD - GAIN_QUIET))


def _weighted_mean(parts: Iterable[tuple[float, float]]) -> float:
    pairs = list(parts)
    total = sum(weight for weight, _ in pairs)
    return sum(weight * value for weight, value in pairs) / total


def _mood_key(mood: str | None) -> str:
    return (mood or "").strip().lower()


def _finish(base: float, track_id: str, feature: str) -> float:
    return round(clip01(base + jitter(track_id, feature)), 3)


def estimate_energy(
    track_id: str,
    genre: str,
    tempo: float,
    *,
    gain: float | None = None,
    mood: str | None = None,
) -> float:
    parts = [
        (ENERGY_WEIGHTS["prior"], prior_for(genre).energy),
        (ENERGY_WEIGHTS["tempo"], tempo_term(tempo)),
    ]
    loud = loudness_term(gain)
    if loud is not None:
        parts.append((ENERGY_WEIGHTS["loudness"], loud))
    base = _weighted_mean(parts) + MOOD_ENERGY_DELTA.get(_mood_key(mood), 0.0)
    return _finish(base, track_id, "energy")


def estimate_valence(
    track_id: str,
    genre: str,
    tempo: float,
    *,
    mood: str | None = None,
    mode: str | None = None,
) -> float:
    base = _weighted_mean(
        [
            (VALENCE_WEIGHTS["prior"], prior_for(genre).valence),
            (VALENCE_WEIGHTS["tempo"], tempo_term(tempo)),
        ]
    )
    base += MOOD_VALENCE_DELTA.get(_mood_key(mood), 0.0)
    base += MODE_VALENCE_DELTA.get((mode or "").lower(), 0.0)
    return _finish(base, track_id, "valence")


def estimate_danceability(track_id: str, genre: str, tempo: float) -> float:
    base = _weighted_mean(
        [
            (DANCE_WEIGHTS["prior"], prior_for(genre).danceability),
            (DANCE_WEIGHTS["tempo"], dance_tempo_term(tempo)),
        ]
    )
    return _finish(base, track_id, "danceability")


def parse_mode(musical_key: Any) -> str | None:
    """`major` or `minor` from an Audius key such as `E flat minor`."""
    if not isinstance(musical_key, str):
        return None
    last = musical_key.strip().lower().rsplit(" ", 1)[-1]
    return last if last in MODE_VALENCE_DELTA else None


# --------------------------------------------------------------------------
# Pure helpers: popularity
# --------------------------------------------------------------------------


def log_scale_popularity(values: Sequence[float | None]) -> list[int | None]:
    """Scale raw counts to 0-100 on a log scale over this batch.

    None or negative inputs give None. When every value is equal the scale is
    degenerate and all rows get 50.
    """
    logs = [
        math.log1p(v) if v is not None and math.isfinite(v) and v >= 0 else None
        for v in values
    ]
    valid = [x for x in logs if x is not None]
    if not valid:
        return [None] * len(values)
    low, high = min(valid), max(valid)
    if high == low:
        return [50 if x is not None else None for x in logs]
    return [
        None if x is None else round(100 * (x - low) / (high - low)) for x in logs
    ]


# --------------------------------------------------------------------------
# Candidates and mapping
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class Candidate:
    """Source metadata for one track, before features are estimated."""

    source: str  # "deezer" | "audius"
    native_id: str
    artist: str
    title: str
    genre: str
    tempo: float
    tempo_tag: str
    duration_sec: int
    popularity_raw: float | None
    gain: float | None = None
    mood: str | None = None
    mode: str | None = None

    @property
    def row_id(self) -> str:
        return ("dz" if self.source == "deezer" else "au") + self.native_id


@dataclass(frozen=True)
class BuiltRow:
    candidate: Candidate
    csv_row: dict[str, str]
    row: DatasetRow

    @property
    def source(self) -> str:
        return self.candidate.source

    @property
    def genre(self) -> str:
        return self.candidate.genre


def _clean(value: Any) -> str:
    return "" if value is None else str(value).strip()


def parse_deezer(
    chart_item: dict[str, Any],
    detail: dict[str, Any] | None,
    genre: str,
    fallback: str = "skip",
    max_duration: int = MAX_DURATION_SEC,
) -> tuple[Candidate | None, str | None]:
    """Map a Deezer chart item plus its `/track/{id}` detail to a Candidate.

    Returns `(candidate, None)` or `(None, skip_reason)`.
    """
    if not detail or "error" in detail:
        return None, "detail_failed"
    if detail.get("readable") is False:
        return None, "unreadable"
    title = _clean(detail.get("title") or chart_item.get("title"))
    artist = _clean(
        (detail.get("artist") or {}).get("name")
        or (chart_item.get("artist") or {}).get("name")
    )
    duration = detail.get("duration") or chart_item.get("duration")
    native_id = detail.get("id") or chart_item.get("id")
    if not (title and artist and native_id) or not _positive_int(duration):
        return None, "invalid"
    if duration > max_duration:
        return None, "too_long"
    tempo = resolve_tempo(detail.get("bpm"), genre, source="deezer", fallback=fallback)
    if tempo is None:
        return None, "no_bpm"
    rank = _as_float(detail.get("rank", chart_item.get("rank")))
    return (
        Candidate(
            source="deezer",
            native_id=str(native_id),
            artist=artist,
            title=title,
            genre=genre,
            tempo=tempo.tempo,
            tempo_tag=tempo.tag,
            duration_sec=int(duration),
            popularity_raw=rank,
            gain=_as_float(detail.get("gain")),
        ),
        None,
    )


def parse_audius(
    raw: dict[str, Any],
    genre: str,
    fallback: str = "skip",
    max_duration: int = MAX_DURATION_SEC,
) -> tuple[Candidate | None, str | None]:
    """Map an Audius trending track to a Candidate."""
    if (
        raw.get("is_delete")
        or raw.get("is_unlisted")
        or raw.get("is_streamable") is False
        or raw.get("is_stream_gated")
    ):
        return None, "not_streamable"
    title = _clean(raw.get("title"))
    artist = _clean((raw.get("user") or {}).get("name"))
    native_id = _clean(raw.get("id"))
    duration = raw.get("duration")
    if not (title and artist and native_id) or not _positive_int(duration):
        return None, "invalid"
    if duration > max_duration:
        return None, "too_long"
    tempo = resolve_tempo(raw.get("bpm"), genre, source="audius", fallback=fallback)
    if tempo is None:
        return None, "no_bpm"
    mood = _clean(raw.get("mood")).lower() or None
    return (
        Candidate(
            source="audius",
            native_id=native_id,
            artist=artist,
            title=title,
            genre=genre,
            tempo=tempo.tempo,
            tempo_tag=tempo.tag,
            duration_sec=int(duration),
            popularity_raw=_as_float(raw.get("play_count")),
            mood=mood,
            mode=parse_mode(raw.get("musical_key")),
        ),
        None,
    )


def _positive_int(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 1


def feature_source_for(candidate: Candidate, popularity: int | None) -> str:
    pop_source = (
        "none"
        if popularity is None
        else "deezer_rank" if candidate.source == "deezer" else "audius_play_count"
    )
    return (
        f"tempo:{candidate.tempo_tag};energy:heuristic;valence:heuristic;"
        f"danceability:heuristic;popularity:{pop_source};model:{HEURISTIC_MODEL}"
    )


def map_candidate(candidate: Candidate, popularity: int | None) -> dict[str, str]:
    """CSV cells for one candidate. Features are heuristic estimates."""
    row_id = candidate.row_id
    tags = [candidate.genre] + ([candidate.mood] if candidate.mood else [])
    return {
        "track_id": row_id,
        "artist": candidate.artist,
        "title": candidate.title,
        "energy": f"{estimate_energy(row_id, candidate.genre, candidate.tempo, gain=candidate.gain, mood=candidate.mood):.3f}",
        "valence": f"{estimate_valence(row_id, candidate.genre, candidate.tempo, mood=candidate.mood, mode=candidate.mode):.3f}",
        "tempo": f"{candidate.tempo:.1f}",
        "danceability": f"{estimate_danceability(row_id, candidate.genre, candidate.tempo):.3f}",
        "tags": TAG_SEPARATOR.join(tags),
        "duration_sec": str(candidate.duration_sec),
        "popularity": "" if popularity is None else str(popularity),
        "feature_source": feature_source_for(candidate, popularity),
    }


def validate_row(csv_row: dict[str, str]) -> DatasetRow | None:
    """Validate through the same shape the loader builds from a CSV record."""
    raw: dict[str, Any] = dict(csv_row)
    for column in ("danceability", "duration_sec", "popularity"):
        if not raw[column].strip():
            raw[column] = None
    raw["tags"] = raw["tags"].split(TAG_SEPARATOR)
    try:
        return DatasetRow.model_validate(raw)
    except ValidationError:
        return None


def build_rows(
    candidates: Sequence[Candidate], stats: Counter[str]
) -> list[BuiltRow]:
    """Scale popularity per source, map, and validate. Drops invalid rows."""
    popularity: dict[int, int | None] = {}
    for source in ("deezer", "audius"):
        indices = [i for i, c in enumerate(candidates) if c.source == source]
        scaled = log_scale_popularity([candidates[i].popularity_raw for i in indices])
        popularity.update(zip(indices, scaled, strict=True))

    built: list[BuiltRow] = []
    for index, candidate in enumerate(candidates):
        csv_row = map_candidate(candidate, popularity[index])
        row = validate_row(csv_row)
        if row is None:
            stats["invalid_rows_dropped"] += 1
            continue
        built.append(BuiltRow(candidate, csv_row, row))
    return built


# --------------------------------------------------------------------------
# Dedup and trimming
# --------------------------------------------------------------------------

SOURCE_PREFERENCE = {"deezer": 0, "audius": 1}


def dedupe_rows(
    rows: Sequence[BuiltRow], stats: Counter[str]
) -> list[BuiltRow]:
    """One row per `dedup_key`. Deezer wins over Audius.

    A key that still has two or more rows from the winning source is
    ambiguous and every row with that key is dropped, so the loader's index
    never sees a duplicate. Keys with an empty part are dropped too.
    """
    groups: dict[tuple[str, str], list[BuiltRow]] = {}
    for built in rows:
        key = dedup_key(built.row.artist, built.row.title)
        if not key[0] or not key[1]:
            stats["unusable_key_dropped"] += 1
            continue
        groups.setdefault(key, []).append(built)

    kept: list[BuiltRow] = []
    for group in groups.values():
        best_rank = min(SOURCE_PREFERENCE[b.source] for b in group)
        best = [b for b in group if SOURCE_PREFERENCE[b.source] == best_rank]
        if len(best) > 1:
            stats["ambiguous_key_rows_dropped"] += len(group)
            continue
        stats["cross_source_duplicates_dropped"] += len(group) - 1
        kept.append(best[0])
    return kept


def trim_to_max(rows: Sequence[BuiltRow], max_rows: int) -> list[BuiltRow]:
    """Keep at most `max_rows`, cycling over (source, genre) groups."""
    if len(rows) <= max_rows:
        return list(rows)
    groups: dict[tuple[str, str], deque[BuiltRow]] = defaultdict(deque)
    for built in rows:
        groups[(built.source, built.genre)].append(built)
    kept: list[BuiltRow] = []
    while len(kept) < max_rows:
        for queue in groups.values():
            if queue and len(kept) < max_rows:
                kept.append(queue.popleft())
    order = {id(b): i for i, b in enumerate(rows)}
    return sorted(kept, key=lambda b: order[id(b)])


# --------------------------------------------------------------------------
# HTTP: rate limit, retries
# --------------------------------------------------------------------------


class RateLimiter:
    """Sliding window: at most `max_calls` acquisitions per `period` seconds."""

    def __init__(
        self,
        max_calls: int = DEEZER_MAX_CALLS,
        period: float = DEEZER_WINDOW_SEC,
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._max = max_calls
        self._period = period
        self._clock = clock
        self._sleep = sleep
        self._calls: deque[float] = deque()
        self._lock = asyncio.Lock()

    async def acquire(self) -> None:
        async with self._lock:
            while True:
                now = self._clock()
                while self._calls and now - self._calls[0] >= self._period:
                    self._calls.popleft()
                if len(self._calls) < self._max:
                    self._calls.append(now)
                    return
                await self._sleep(self._calls[0] + self._period - now)


def backoff_delay(attempt: int, retry_after: float | None = None) -> float:
    """Seconds to wait before retry number `attempt` (0-based)."""
    if retry_after is not None and retry_after > 0:
        return min(retry_after, BACKOFF_CAP_SEC)
    return min(BACKOFF_BASE_SEC * 2**attempt, BACKOFF_CAP_SEC)


def safe_url(url: str) -> str:
    """Scheme, host and path only. Query strings can carry tokens."""
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}{parts.path}"


class Fetcher:
    """GET JSON with a concurrency bound, optional rate limit and retries."""

    def __init__(
        self,
        client: httpx.AsyncClient,
        *,
        name: str,
        stats: Counter[str],
        limiter: RateLimiter | None = None,
        concurrency: int = CONCURRENCY,
        max_retries: int = MAX_RETRIES,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._client = client
        self._name = name
        self._stats = stats
        self._limiter = limiter
        self._semaphore = asyncio.Semaphore(concurrency)
        self._max_retries = max_retries
        self._sleep = sleep

    async def get_json(
        self, url: str, params: dict[str, Any] | None = None
    ) -> dict[str, Any] | None:
        """Parsed JSON object, or None after a final failure or a no-data error."""
        for attempt in range(self._max_retries + 1):
            retry_after: float | None = None
            reason: str | None = None
            try:
                if self._limiter is not None:
                    await self._limiter.acquire()
                async with self._semaphore:
                    response = await self._client.get(url, params=params)
                self._stats[f"{self._name}_requests"] += 1
                status = response.status_code
                if status == 429 or status >= 500:
                    reason = f"http {status}"
                    retry_after = _retry_after(response)
                elif status >= 400:
                    log.debug("GET %s -> %s (no retry)", safe_url(url), status)
                    return None
                else:
                    payload = response.json()
                    if not isinstance(payload, dict):
                        return None
                    error = payload.get("error")
                    if isinstance(error, dict):
                        if error.get("code") == DEEZER_QUOTA_ERROR_CODE:
                            reason = "deezer quota error"
                        else:
                            log.debug(
                                "GET %s -> error code %s (no retry)",
                                safe_url(url),
                                error.get("code"),
                            )
                            return None
                    else:
                        return payload
            except httpx.TransportError as exc:
                reason = type(exc).__name__
            except ValueError:  # invalid JSON
                return None

            if attempt == self._max_retries:
                break
            delay = backoff_delay(attempt, retry_after)
            self._stats[f"{self._name}_retries"] += 1
            log.debug(
                "GET %s failed (%s), retry %d in %.1fs",
                safe_url(url),
                reason,
                attempt + 1,
                delay,
            )
            await self._sleep(delay)
        self._stats[f"{self._name}_failed_requests"] += 1
        log.debug("GET %s gave up", safe_url(url))
        return None


def _retry_after(response: httpx.Response) -> float | None:
    value = response.headers.get("Retry-After")
    try:
        return float(value) if value is not None else None
    except ValueError:
        return None


# --------------------------------------------------------------------------
# Collection
# --------------------------------------------------------------------------


def spread_order(items: Sequence[T], key: Callable[[T], Any]) -> list[T]:
    """Deterministic order that spreads over the chart instead of taking the top."""
    return sorted(
        items, key=lambda item: hashlib.sha1(str(key(item)).encode()).hexdigest()
    )


def chunked(items: Sequence[T], size: int) -> Iterator[Sequence[T]]:
    for start in range(0, len(items), size):
        yield items[start : start + size]


def per_genre_cap(target: int, share: float, genres: int) -> int:
    return max(1, math.ceil(target * share * OVERSAMPLE / max(genres, 1)))


def _artist_key(artist: str) -> str:
    return artist.casefold()


async def collect_deezer(
    fetcher: Fetcher,
    target: int,
    fallback: str,
    stats: Counter[str],
    max_duration: int = MAX_DURATION_SEC,
) -> list[Candidate]:
    genre_list = await fetcher.get_json(f"{DEEZER_API}/genre")
    available = {
        g.get("id")
        for g in (genre_list or {}).get("data", [])
        if isinstance(g, dict)
    }
    genres = {
        gid: label
        for gid, label in DEEZER_GENRES.items()
        if not available or gid in available
    }
    for gid in DEEZER_GENRES.keys() - genres.keys():
        log.warning("deezer genre id %s not in /genre; skipped", gid)
    cap = per_genre_cap(target, DEEZER_SHARE, len(genres))

    out: list[Candidate] = []
    attempted: set[int] = set()
    artists: Counter[str] = Counter()
    for gid, label in genres.items():
        chart = await fetcher.get_json(
            f"{DEEZER_API}/chart/{gid}/tracks", {"limit": CHART_LIMIT}
        )
        items = [
            item
            for item in (chart or {}).get("data", [])
            if isinstance(item, dict) and item.get("id") is not None
        ]
        accepted = 0
        for chunk in chunked(spread_order(items, lambda t: t["id"]), CONCURRENCY):
            if accepted >= cap:
                break
            todo = [
                item
                for item in chunk
                if item["id"] not in attempted
                and artists[_artist_key(_clean((item.get("artist") or {}).get("name")))]
                < MAX_TRACKS_PER_ARTIST
            ]
            attempted.update(item["id"] for item in todo)
            details = await asyncio.gather(
                *(fetcher.get_json(f"{DEEZER_API}/track/{item['id']}") for item in todo)
            )
            for item, detail in zip(todo, details, strict=True):
                candidate, reason = parse_deezer(item, detail, label, fallback, max_duration)
                if candidate is None:
                    stats[f"deezer_skipped_{reason}"] += 1
                    continue
                akey = _artist_key(candidate.artist)
                if accepted >= cap or artists[akey] >= MAX_TRACKS_PER_ARTIST:
                    continue
                artists[akey] += 1
                accepted += 1
                out.append(candidate)
        log.info("deezer %-11s %d/%d tracks", label, accepted, cap)
    return out


async def collect_audius(
    fetcher: Fetcher,
    target: int,
    fallback: str,
    stats: Counter[str],
    max_duration: int = MAX_DURATION_SEC,
) -> list[Candidate]:
    cap = per_genre_cap(target, 1 - DEEZER_SHARE, len(AUDIUS_GENRES))
    out: list[Candidate] = []
    seen: set[str] = set()
    artists: Counter[str] = Counter()
    for param, label in AUDIUS_GENRES.items():
        payload = await fetcher.get_json(
            f"{AUDIUS_API}/v1/tracks/trending",
            {
                "genre": param,
                "limit": AUDIUS_TRENDING_LIMIT,
                "time": "allTime",
                "app_name": APP_NAME,
            },
        )
        items = [
            item
            for item in (payload or {}).get("data", [])
            if isinstance(item, dict) and item.get("id")
        ]
        accepted = 0
        for item in spread_order(items, lambda t: t["id"]):
            if accepted >= cap:
                break
            if item["id"] in seen:
                continue
            candidate, reason = parse_audius(item, label, fallback, max_duration)
            if candidate is None:
                stats[f"audius_skipped_{reason}"] += 1
                continue
            akey = _artist_key(candidate.artist)
            if artists[akey] >= MAX_TRACKS_PER_ARTIST:
                continue
            seen.add(item["id"])
            artists[akey] += 1
            accepted += 1
            out.append(candidate)
        log.info("audius %-11s %d/%d tracks", label, accepted, cap)
    return out


# --------------------------------------------------------------------------
# Output: backup and atomic write
# --------------------------------------------------------------------------


def copy_without_overwrite(src: Path, dst: Path) -> bool:
    """Copy `src` to `dst` with its timestamps. Never overwrites `dst`.

    Returns False, and copies nothing, when `dst` already exists.
    """
    try:
        with src.open("rb") as reader, dst.open("xb") as writer:
            shutil.copyfileobj(reader, writer)
    except FileExistsError:
        return False
    shutil.copystat(src, dst)
    return True


def backup_existing(out: Path) -> Path | None:
    """Copy a hand-made `out` to `dataset.manual.csv` next to it.

    Returns the backup path when a copy was made, else None. Never overwrites
    an existing backup. A file that already has a `feature_source` column was
    produced by this script and is not worth keeping.
    """
    if not out.is_file():
        return None
    backup = out.with_name(MANUAL_BACKUP_NAME)
    if backup.exists():
        return None
    with out.open(encoding="utf-8-sig", newline="") as handle:
        header = next(csv.reader(handle), [])
    if "feature_source" in header:
        return None
    return backup if copy_without_overwrite(out, backup) else None


class VerificationError(RuntimeError):
    pass


def write_csv_atomic(
    out: Path, csv_rows: Sequence[Mapping[str, str]], columns: Sequence[str]
) -> None:
    """Write a temp file next to `out`, verify it with the loader, then rename.

    The temp file keeps a `.csv` suffix because the loader checks it. The check
    needs every row valid and every `dedup_key` unambiguous. If it fails,
    `out` is left untouched.
    """
    out.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=out.parent, prefix=f".{out.stem}.", suffix=".csv"
    )
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=columns, lineterminator="\n")
            writer.writeheader()
            writer.writerows(csv_rows)
            handle.flush()
            os.fsync(handle.fileno())
        loaded = load_dataset(tmp)
        if len(loaded) != len(csv_rows) or len(FeatureIndex.from_rows(loaded)) != len(
            csv_rows
        ):
            raise VerificationError(
                f"loader check failed: {len(csv_rows)} written, {len(loaded)} valid, "
                f"{len(FeatureIndex.from_rows(loaded))} unambiguous"
            )
        tmp.chmod(0o644)
        os.replace(tmp, out)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def write_atomic(out: Path, rows: Sequence[BuiltRow]) -> None:
    """`write_csv_atomic` for the rows this script built, in `CSV_COLUMNS`."""
    write_csv_atomic(out, [b.csv_row for b in rows], CSV_COLUMNS)


# --------------------------------------------------------------------------
# Summary
# --------------------------------------------------------------------------

HEURISTIC_WARNING = (
    "WARNING: energy, valence and danceability are HEURISTIC ESTIMATES derived\n"
    "from genre priors, tempo, Deezer loudness (gain) and Audius mood/key. They\n"
    "are NOT measurements. Real fields: artist, title, duration, genre, tempo\n"
    "(source BPM, with genre-range half/double correction) and popularity (from\n"
    "rank / play_count). See `feature_source`."
)


def _histogram(values: Sequence[float], bins: int = 5) -> list[int]:
    counts = [0] * bins
    for value in values:
        counts[min(int(value * bins), bins - 1)] += 1
    return counts


def format_summary(
    rows: Sequence[BuiltRow],
    stats: Counter[str],
    *,
    written: Path | None,
    max_duration: int = MAX_DURATION_SEC,
) -> str:
    lines = ["", "=" * 72, "DATASET SUMMARY", "=" * 72, HEURISTIC_WARNING, ""]
    lines.append(f"total rows: {len(rows)}")
    if written is not None:
        lines.append(f"written to: {written}")
    else:
        lines.append("written to: (dry run, nothing written)")
    by_source = Counter(b.source for b in rows)
    lines.append("per source: " + ", ".join(f"{k}={v}" for k, v in sorted(by_source.items())))
    lines.append("per genre:")
    genre_counts: dict[tuple[str, str], int] = Counter((b.source, b.genre) for b in rows)
    for (source, genre), count in sorted(genre_counts.items()):
        lines.append(f"  {source:<7} {genre:<12} {count}")

    tempo_tags = Counter(b.candidate.tempo_tag for b in rows)
    lines.append("tempo source: " + ", ".join(f"{k}={v}" for k, v in sorted(tempo_tags.items())))
    skipped_bpm = {
        k: v for k, v in sorted(stats.items()) if k.endswith("_skipped_no_bpm")
    }
    lines.append(
        "tracks skipped for missing BPM: "
        + (", ".join(f"{k.split('_')[0]}={v}" for k, v in skipped_bpm.items()) or "0")
    )
    skipped_long = {
        k: v for k, v in sorted(stats.items()) if k.endswith("_skipped_too_long")
    }
    lines.append(
        "tracks skipped for duration over the limit: "
        + (
            ", ".join(f"{k.split('_')[0]}={v}" for k, v in skipped_long.items())
            or "0"
        )
        + f" (limit {max_duration} s)"
    )
    lines.append(
        "tempo corrections (genre-range double/half): "
        + ", ".join(
            f"{name}={sum(v for k, v in tempo_tags.items() if f'_{name}' in k)}"
            for name in ("halved", "doubled")
        )
    )

    lines.append("feature ranges (min / mean / max, histogram over 5 equal bins 0-1):")
    for name in ("energy", "valence", "danceability"):
        values = [getattr(b.row, name) for b in rows]
        if values:
            lines.append(
                f"  {name:<12} {min(values):.2f} / {statistics.fmean(values):.2f} / "
                f"{max(values):.2f}   {_histogram(values)}"
            )
    tempos = [b.row.tempo for b in rows]
    if tempos:
        lines.append(
            f"  {'tempo':<12} {min(tempos):.0f} / {statistics.fmean(tempos):.0f} / "
            f"{max(tempos):.0f}   (BPM, source values after correction)"
        )
    pops = [b.row.popularity for b in rows if b.row.popularity is not None]
    if pops:
        lines.append(
            f"  {'popularity':<12} {min(pops)} / {statistics.fmean(pops):.0f} / {max(pops)}"
        )
    durations = [b.row.duration_sec for b in rows if b.row.duration_sec]
    if durations:
        lines.append(
            f"  {'duration_sec':<12} {min(durations)} / {statistics.fmean(durations):.0f} / {max(durations)}"
        )

    low = sum(1 for b in rows if b.row.valence <= 0.35)
    high = sum(1 for b in rows if b.row.valence >= 0.65)
    lines.append(f"valence <= 0.35: {low}   valence >= 0.65: {high}   (Plot Twist contrast)")

    per_artist = Counter(_artist_key(b.row.artist) for b in rows)
    multi = sum(1 for count in per_artist.values() if count >= 2)
    lines.append(f"artists: {len(per_artist)}, with 2+ tracks: {multi}")

    gains: dict[str, list[float]] = defaultdict(list)
    for b in rows:
        if b.candidate.gain is not None:
            gains[b.genre].append(b.candidate.gain)
    if gains:
        lines.append("median Deezer gain by genre (dB; loudness proxy check):")
        lines.append(
            "  "
            + ", ".join(
                f"{genre}={statistics.median(values):.1f}"
                for genre, values in sorted(gains.items())
            )
        )

    lines.append("pipeline counters:")
    for key, value in sorted(stats.items()):
        lines.append(f"  {key}: {value}")
    return "\n".join(lines)


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="python -m scripts.build_dataset",
        description=(
            "Build the local dataset from Deezer and Audius metadata. "
            "energy/valence/danceability are heuristic estimates, not measurements."
        ),
    )
    parser.add_argument("--out", type=Path, default=Path(DEFAULT_OUT))
    parser.add_argument("--target", type=int, default=400, help="rows to aim for")
    parser.add_argument("--max", type=int, default=500, dest="max_rows", help="hard row cap")
    parser.add_argument(
        "--dry-run", action="store_true", help="fetch and print the summary only"
    )
    parser.add_argument(
        "--tempo-fallback",
        choices=("skip", "genre-default"),
        default="skip",
        help="what to do when the source has no BPM (default: skip the track)",
    )
    parser.add_argument(
        "--max-duration",
        type=int,
        default=MAX_DURATION_SEC,
        metavar="SECONDS",
        help=f"skip tracks longer than this (default: {MAX_DURATION_SEC})",
    )
    parser.add_argument("-v", "--verbose", action="store_true")
    args = parser.parse_args(argv)
    if args.target < 1 or args.max_rows < args.target:
        parser.error("--target must be >= 1 and --max must be >= --target")
    if args.max_duration < 1:
        parser.error("--max-duration must be >= 1")
    return args


async def run(args: argparse.Namespace) -> int:
    stats: Counter[str] = Counter()
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    timeout = httpx.Timeout(REQUEST_TIMEOUT_SEC)
    async with httpx.AsyncClient(headers=headers, timeout=timeout) as client:
        deezer = Fetcher(client, name="deezer", stats=stats, limiter=RateLimiter())
        audius = Fetcher(client, name="audius", stats=stats)
        # Deezer is the slow, rate-limited source; Audius runs alongside it.
        deezer_c, audius_c = await asyncio.gather(
            collect_deezer(
                deezer, args.target, args.tempo_fallback, stats, args.max_duration
            ),
            collect_audius(
                audius, args.target, args.tempo_fallback, stats, args.max_duration
            ),
        )

    candidates = [*deezer_c, *audius_c]
    stats["candidates_fetched"] = len(candidates)
    built = build_rows(candidates, stats)
    deduped = dedupe_rows(built, stats)
    final = trim_to_max(deduped, args.max_rows)
    stats["trimmed_to_max"] = len(deduped) - len(final)

    if not final:
        print("No rows were collected; nothing written.", file=sys.stderr)
        print(format_summary(final, stats, written=None, max_duration=args.max_duration))
        return 1

    written: Path | None = None
    if not args.dry_run:
        backup = backup_existing(args.out)
        if backup is not None:
            print(f"Backed up existing dataset to {backup}")
        try:
            write_atomic(args.out, final)
        except VerificationError as exc:
            print(f"ERROR: {exc}; {args.out} left unchanged", file=sys.stderr)
            return 1
        written = args.out
    print(format_summary(final, stats, written=written, max_duration=args.max_duration))
    if len(final) < 300:
        print(f"\nNote: only {len(final)} rows (aimed for 300-500).", file=sys.stderr)
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(levelname)s %(message)s",
    )
    # httpx logs full request URLs at INFO; keep them out of the output.
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
    return asyncio.run(run(args))


if __name__ == "__main__":
    sys.exit(main())
