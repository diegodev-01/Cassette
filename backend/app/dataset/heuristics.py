"""Metadata-based feature heuristics, shared by the dataset builder and Side B.

Neither Deezer nor Audius (nor most sources) publish energy, valence or
danceability. These tables and helpers estimate them from metadata only:
genre, BPM, mood, musical mode and loudness. They are estimates, not
measurements.

Two callers use them:

* `scripts/build_dataset.py` writes dataset rows. It adds a deterministic
  jitter (`estimate_*`), so two rows never share an identical vector.
* `app/recommender/estimate.py` estimates the features of a Side A track that
  is not in the dataset. It uses the jitter-free `base_*` functions.

Pure module: no I/O and no network.
"""

import hashlib
import math
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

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

# Lowercase source tag -> keys of `GENRE_PRIORS`. A tag may map to several
# priors when no single one fits (they are averaged). Tags that are already a
# prior key (`pop`, `rock`, `hip-hop`...) need no entry. Unknown tags map to
# nothing. Sources of the keys:
#
# * iTunes `primaryGenreName` (the names Apple publishes for its genres).
# * Audius `genre` (its documented genre and electronic sub-genre list).
# * SoundCloud `genre`, which is free text (typically "Hip-hop & Rap").
# * Jamendo genres, which are already close to the prior keys.
#
# Moods are not here: they use `MOOD_*_DELTA`. Every value must be a key of
# `GENRE_PRIORS` (a test checks it).
GENRE_ALIASES: dict[str, tuple[str, ...]] = {
    # pop
    "k-pop": ("pop",),
    "j-pop": ("pop",),
    "c-pop": ("pop",),
    "dance pop": ("pop",),
    "synthpop": ("pop",),
    "synth-pop": ("pop",),
    "electropop": ("pop",),
    "hyperpop": ("pop",),
    "disco": ("pop",),
    "pop/rock": ("pop", "rock"),
    "teen pop": ("pop",),
    # rock
    "hard rock": ("rock",),
    "classic rock": ("rock",),
    "rock & roll": ("rock",),
    "rock and roll": ("rock",),
    "punk": ("rock",),
    "punk rock": ("rock",),
    "pop punk": ("rock",),
    "grunge": ("rock",),
    "blues rock": ("rock",),
    "psychedelic rock": ("rock",),
    # alternative
    "indie": ("alternative",),
    "indie rock": ("alternative",),
    "indie pop": ("alternative",),
    "alternative rock": ("alternative",),
    "emo": ("alternative",),
    "post-punk": ("alternative",),
    "shoegaze": ("alternative",),
    # electronic
    "dance": ("electronic",),
    "dance & edm": ("electronic",),
    "edm": ("electronic",),
    "electronica": ("electronic",),
    "electro": ("electronic",),
    "house": ("electronic",),
    "deep house": ("electronic",),
    "tech house": ("electronic",),
    "progressive house": ("electronic",),
    "future house": ("electronic",),
    "tropical house": ("electronic",),
    "techno": ("electronic",),
    "trance": ("electronic",),
    "dubstep": ("electronic",),
    "drum & bass": ("electronic",),
    "drum and bass": ("electronic",),
    "jungle": ("electronic",),
    "future bass": ("electronic",),
    "hardstyle": ("electronic",),
    "glitch hop": ("electronic",),
    "jersey club": ("electronic",),
    "moombahton": ("electronic",),
    "synthwave": ("electronic",),
    "vaporwave": ("electronic",),
    "experimental": ("electronic", "ambient"),
    # hip-hop
    "hip-hop/rap": ("hip-hop",),
    "hip-hop & rap": ("hip-hop",),
    "hip hop": ("hip-hop",),
    "hiphop": ("hip-hop",),
    "rap": ("hip-hop",),
    "trap": ("hip-hop",),
    "drill": ("hip-hop",),
    "grime": ("hip-hop",),
    "boom bap": ("hip-hop",),
    "lo-fi": ("hip-hop", "ambient"),
    "lofi": ("hip-hop", "ambient"),
    # r&b
    "r&b/soul": ("r&b",),
    "r&b & soul": ("r&b",),
    "rnb": ("r&b",),
    "soul": ("r&b",),
    "neo soul": ("r&b",),
    "funk": ("r&b",),
    "gospel": ("r&b",),
    # jazz
    "jazz & blues": ("jazz",),
    "blues": ("jazz",),
    "smooth jazz": ("jazz",),
    "swing": ("jazz",),
    "big band": ("jazz",),
    "bossa nova": ("jazz", "latin"),
    # classical
    "opera": ("classical",),
    "orchestral": ("classical",),
    "piano": ("classical",),
    "score": ("classical",),
    "soundtrack": ("classical", "pop"),
    # reggae
    "dancehall": ("reggae",),
    "ska": ("reggae",),
    "dub": ("reggae",),
    "reggae rock": ("reggae", "rock"),
    # latin
    "latino": ("latin",),
    "música mexicana": ("latin",),
    "musica mexicana": ("latin",),
    "regional mexicano": ("latin",),
    "urbano latino": ("latin",),
    "reggaeton": ("latin",),
    "latin pop": ("latin", "pop"),
    "salsa": ("latin",),
    "bachata": ("latin",),
    "cumbia": ("latin",),
    "merengue": ("latin",),
    "flamenco": ("latin", "acoustic"),
    "tango": ("latin",),
    "samba": ("latin",),
    # metal
    "heavy metal": ("metal",),
    "death metal": ("metal",),
    "black metal": ("metal",),
    "thrash metal": ("metal",),
    "metalcore": ("metal",),
    # folk
    "singer/songwriter": ("folk", "acoustic"),
    "folk & singer-songwriter": ("folk", "acoustic"),
    "singer-songwriter": ("folk", "acoustic"),
    "indie folk": ("folk", "alternative"),
    "country": ("folk", "pop"),
    "americana": ("folk",),
    "bluegrass": ("folk",),
    "celtic": ("folk",),
    # acoustic
    "unplugged": ("acoustic",),
    "easy listening": ("acoustic",),
    # ambient
    "new age": ("ambient",),
    "chill": ("ambient",),
    "chillout": ("ambient",),
    "downtempo": ("ambient",),
    "meditation": ("ambient",),
    "drone": ("ambient",),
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
    bpm = as_float(raw_bpm)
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


def normalize_tag(tag: str) -> str:
    """Lowercase, trimmed, whitespace-collapsed form used to look tags up."""
    return " ".join(tag.casefold().split())


def genres_for_tag(tag: str) -> tuple[str, ...]:
    """Keys of `GENRE_PRIORS` a source tag maps to, or `()` when unknown.

    A tag that is already a prior key maps to itself. Otherwise
    `GENRE_ALIASES` decides.
    """
    key = normalize_tag(tag)
    if key in GENRE_PRIORS:
        return (key,)
    return GENRE_ALIASES.get(key, ())


def canonical_genres(tags: Iterable[str]) -> set[str]:
    """The set of `GENRE_PRIORS` keys the tags map to.

    Tags that are already a prior key stay, aliases (`GENRE_ALIASES`) map to
    their keys, and everything else is dropped. Moods are not genres, so a mood
    tag never adds one. The result is a set: sort it where order matters.
    """
    genres: set[str] = set()
    for tag in tags:
        genres.update(genres_for_tag(tag))
    return genres


def as_float(value: Any) -> float | None:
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
    value = as_float(gain)
    if value is None or not (GAIN_PLAUSIBLE[0] <= value <= GAIN_PLAUSIBLE[1]):
        return None
    return clip01((value - GAIN_QUIET) / (GAIN_LOUD - GAIN_QUIET))


def _weighted_mean(parts: Iterable[tuple[float, float]]) -> float:
    pairs = list(parts)
    total = sum(weight for weight, _ in pairs)
    return sum(weight * value for weight, value in pairs) / total


def mood_key(mood: str | None) -> str:
    return (mood or "").strip().lower()


def mood_deltas(mood: str | None) -> tuple[float, float]:
    """`(energy, valence)` deltas of a mood label. Unknown moods give zeros."""
    key = mood_key(mood)
    return MOOD_ENERGY_DELTA.get(key, 0.0), MOOD_VALENCE_DELTA.get(key, 0.0)


def is_known_mood(mood: str | None) -> bool:
    """Whether `mood` is in the mood map with a non-zero effect.

    "other" is in the map with zero deltas: it carries no signal.
    """
    return mood_deltas(mood) != (0.0, 0.0)


def _finish(base: float, track_id: str, feature: str) -> float:
    return round(clip01(base + jitter(track_id, feature)), 3)


# Jitter-free estimates. They take a prior (so callers can average several
# genres) and already resolved deltas. `estimate_*` below adds the jitter.


def base_energy(
    prior: GenrePrior,
    tempo: float,
    *,
    gain: float | None = None,
    mood_delta: float = 0.0,
) -> float:
    parts = [
        (ENERGY_WEIGHTS["prior"], prior.energy),
        (ENERGY_WEIGHTS["tempo"], tempo_term(tempo)),
    ]
    loud = loudness_term(gain)
    if loud is not None:
        parts.append((ENERGY_WEIGHTS["loudness"], loud))
    return _weighted_mean(parts) + mood_delta


def base_valence(
    prior: GenrePrior,
    tempo: float,
    *,
    mood_delta: float = 0.0,
    mode_delta: float = 0.0,
) -> float:
    base = _weighted_mean(
        [
            (VALENCE_WEIGHTS["prior"], prior.valence),
            (VALENCE_WEIGHTS["tempo"], tempo_term(tempo)),
        ]
    )
    base += mood_delta
    base += mode_delta
    return base


def base_danceability(prior: GenrePrior, tempo: float) -> float:
    return _weighted_mean(
        [
            (DANCE_WEIGHTS["prior"], prior.danceability),
            (DANCE_WEIGHTS["tempo"], dance_tempo_term(tempo)),
        ]
    )


def estimate_energy(
    track_id: str,
    genre: str,
    tempo: float,
    *,
    gain: float | None = None,
    mood: str | None = None,
) -> float:
    base = base_energy(
        prior_for(genre), tempo, gain=gain, mood_delta=mood_deltas(mood)[0]
    )
    return _finish(base, track_id, "energy")


def estimate_valence(
    track_id: str,
    genre: str,
    tempo: float,
    *,
    mood: str | None = None,
    mode: str | None = None,
) -> float:
    base = base_valence(
        prior_for(genre),
        tempo,
        mood_delta=mood_deltas(mood)[1],
        mode_delta=MODE_VALENCE_DELTA.get((mode or "").lower(), 0.0),
    )
    return _finish(base, track_id, "valence")


def estimate_danceability(track_id: str, genre: str, tempo: float) -> float:
    return _finish(base_danceability(prior_for(genre), tempo), track_id, "danceability")


def parse_mode(musical_key: Any) -> str | None:
    """`major` or `minor` from an Audius key such as `E flat minor`."""
    if not isinstance(musical_key, str):
        return None
    last = musical_key.strip().lower().rsplit(" ", 1)[-1]
    return last if last in MODE_VALENCE_DELTA else None

