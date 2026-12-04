"""Heuristic language detection for tracks, and the language pool of Side B.

See design.md "Side B Engine > Language pool". No dependency, no network: a
deterministic pure function over a track's title, artist and tags.

`detect_language(title, artist, tags)` returns `Detection(language, confidence)`
where `language` is one of `SUPPORTED_LANGUAGES` or None, and `confidence` is
`"high"` or `"low"` (always `"low"` for None). Three steps, in this order:

1. Script. Letters are counted per Unicode script over title and artist. A
   dominant non-Latin script decides at once:
   Hiragana/Katakana -> `ja`, Hangul -> `ko`, Cyrillic -> `ru`, Arabic -> `ar`,
   Devanagari -> `hi` (all high), and Han without kana -> `zh` (low).
   Limits: Cyrillic is "Cyrillic-script, treated as Russian" (Ukrainian,
   Bulgarian... are not told apart), Arabic script covers Persian and Urdu too,
   Devanagari covers Marathi and Nepali, and kanji-only Japanese titles are
   reported as low-confidence `zh`.
2. Latin-script markers, only when the text is mostly Latin. Each token of the
   title (weight 2) and of the artist (weight 1) earns points per language:
   stopwords (1), distinctive characters or suffixes (1 or 2) and elisions
   such as `j'` or `l'` (1). The best language wins only with a score of at
   least 2 that beats the runner-up by at least 1: `high` from 3, else `low`.
   Anything else gives None. Most English titles are unmarked ("Numb",
   "Psychosocial") and are None on purpose: the tiers of the language pool
   treat them as `unknown`.
3. Tags, only when steps 1 and 2 give None. A documented table maps
   language-associated genres to a language (always `low`). Tags never override
   a script or marker result.

`LanguagePool` and `LanguageTier` turn a selection of languages into the tiers
the Side B pipeline fills by (`in`, `unknown`, `out`).
"""

import re
import unicodedata
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from enum import StrEnum
from typing import Literal, NamedTuple, get_args

LanguageCode = Literal["en", "es", "pt", "fr", "it", "de", "ja", "ko", "zh", "ru", "ar", "hi"]

# ISO 639-1 codes the API accepts, in display order.
SUPPORTED_LANGUAGES: tuple[str, ...] = get_args(LanguageCode)

# The supported languages written in Latin script. A pool with one of them also
# accepts tracks whose language could not be detected (see `LanguagePool`).
LATIN_LANGUAGES: frozenset[str] = frozenset({"en", "es", "pt", "fr", "it", "de"})

Confidence = Literal["high", "low"]


class Detection(NamedTuple):
    language: str | None
    confidence: Confidence


NO_LANGUAGE = Detection(None, "low")

# --------------------------------------------------------------------------
# Step 1: scripts
# --------------------------------------------------------------------------

# Code point ranges of the non-Latin scripts that decide a language.
_KANA = ((0x3040, 0x309F), (0x30A0, 0x30FF), (0x31F0, 0x31FF), (0xFF66, 0xFF9F))
_HANGUL = ((0x1100, 0x11FF), (0x3130, 0x318F), (0xA960, 0xA97F), (0xAC00, 0xD7FF))
_CYRILLIC = ((0x0400, 0x052F), (0x1C80, 0x1C8F), (0x2DE0, 0x2DFF), (0xA640, 0xA69F))
_ARABIC = ((0x0600, 0x06FF), (0x0750, 0x077F), (0x08A0, 0x08FF), (0xFB50, 0xFDFF), (0xFE70, 0xFEFF))
_DEVANAGARI = ((0x0900, 0x097F), (0xA8E0, 0xA8FF))
_HAN = ((0x2E80, 0x2FDF), (0x3400, 0x4DBF), (0x4E00, 0x9FFF), (0xF900, 0xFAFF), (0x20000, 0x2FA1F))
# Latin letters (Basic Latin, Latin-1, Latin Extended A/B, Latin Extended Additional).
_LATIN = ((0x41, 0x5A), (0x61, 0x7A), (0xAA, 0xAA), (0xBA, 0xBA), (0xC0, 0xD6), (0xD8, 0xF6),
          (0xF8, 0x24F), (0x1E00, 0x1EFF))

_SCRIPTS: tuple[tuple[str, tuple[tuple[int, int], ...]], ...] = (
    ("latin", _LATIN),
    ("kana", _KANA),
    ("hangul", _HANGUL),
    ("cyrillic", _CYRILLIC),
    ("arabic", _ARABIC),
    ("devanagari", _DEVANAGARI),
    ("han", _HAN),
)

# Non-Latin scripts and the language each one decides, in precedence order (a
# tie in letter count goes to the first). Han is handled apart.
_SCRIPT_LANGUAGE: tuple[tuple[str, str], ...] = (
    ("kana", "ja"),
    ("hangul", "ko"),
    ("cyrillic", "ru"),
    ("arabic", "ar"),
    ("devanagari", "hi"),
)


def _script_of(char: str) -> str:
    code = ord(char)
    for name, ranges in _SCRIPTS:
        for low, high in ranges:
            if low <= code <= high:
                return name
    return "other"


def count_scripts(text: str) -> Counter[str]:
    """Letters per script (`latin`, `kana`, `hangul`, `cyrillic`, `arabic`,
    `devanagari`, `han`, `other`). Digits, punctuation and symbols are ignored."""
    counts: Counter[str] = Counter()
    for char in text:
        if char.isalpha():
            counts[_script_of(char)] += 1
    return counts


def _by_script(counts: Counter[str]) -> Detection | None:
    """The language a dominant non-Latin script decides, or None."""
    best_language: str | None = None
    best = 0
    for script, language in _SCRIPT_LANGUAGE:
        if counts[script] > best:
            best_language, best = language, counts[script]
    if best_language is not None:
        return Detection(best_language, "high")
    if counts["han"]:
        # Kanji-only Japanese looks the same: low confidence.
        return Detection("zh", "low")
    return None


# --------------------------------------------------------------------------
# Step 2: Latin-script markers
# --------------------------------------------------------------------------

# Distinctive characters, by language: character -> points (once per token).
# Characters shared by several languages are listed in each of them, so the
# margin rule settles them with the stopwords.
CHAR_MARKERS: dict[str, dict[str, int]] = {
    "es": {"ñ": 2},
    "pt": {"ã": 2, "õ": 2, "ç": 1, "ê": 1, "â": 1, "ô": 1},
    "fr": {
        "œ": 2, "è": 1, "ê": 1, "à": 1, "ù": 1, "ç": 1,
        "ë": 1, "ï": 1, "î": 1, "û": 1, "â": 1, "ô": 1,
    },
    "de": {"ß": 2, "ä": 1, "ö": 1, "ü": 1},
    "it": {"ì": 1, "ò": 1, "à": 1, "è": 1, "ù": 1},
}

# Distinctive punctuation, by language: character -> points (once per title or
# artist). It is not part of a word, so it is looked for in the whole text.
PUNCTUATION_MARKERS: dict[str, dict[str, int]] = {
    "es": {"¿": 2, "¡": 2},
}

# Word endings, by language: (suffix, points). The token must be longer.
SUFFIX_MARKERS: dict[str, tuple[tuple[str, int], ...]] = {
    "pt": (("ção", 2), ("ções", 2)),
    "es": (("ción", 2), ("ciones", 2)),
    "it": (("zione", 2), ("zioni", 2)),
}

# Elided articles and pronouns: prefix (with the apostrophe) -> languages.
ELISIONS: dict[str, tuple[str, ...]] = {
    "j'": ("fr",),
    "qu'": ("fr",),
    "n'": ("fr",),
    "t'": ("fr",),
    "c'": ("fr", "it"),
    "l'": ("fr", "it"),
    "d'": ("fr", "it"),
    "m'": ("fr", "it"),
    "s'": ("fr", "it"),
    "un'": ("it",),
    "dell'": ("it",),
    "all'": ("it",),
    "nell'": ("it",),
    "sull'": ("it",),
    "quest'": ("it",),
}

# Frequent short words, by language. Words shared by several languages appear in
# each of them and cancel out. Single-letter English words ("a") are left out.
STOPWORDS: dict[str, tuple[str, ...]] = {
    "en": (
        "the", "you", "me", "my", "your", "love", "i", "i'm", "i'll", "i've", "i'd", "don't",
        "can't", "won't", "it's", "you're", "we're", "in", "of", "on", "to", "and", "with",
        "for", "is", "are", "we", "they", "she", "he", "all", "baby", "night", "like", "just",
        "girl", "boy", "be", "so", "not", "what", "when", "this", "that", "one", "up", "down",
        "back", "heart", "time", "way", "got", "get", "let", "no", "it", "if", "out", "us",
    ),
    "es": (
        "el", "la", "los", "las", "de", "del", "que", "qué", "mi", "tu", "tú", "te", "y", "no",
        "amor", "corazón", "me", "se", "un", "una", "por", "para", "con", "en", "yo", "vida",
        "noche", "bailando", "quiero", "eres", "es", "como", "cómo", "más", "sin", "todo",
        "cuando", "ya", "lo", "le", "mujer", "contigo", "conmigo", "fuego", "dame", "ven",
        "vamos", "hoy", "mañana", "tengo", "siento", "mucho", "o", "ni",
    ),
    "pt": (
        "o", "os", "as", "do", "da", "dos", "das", "não", "você", "meu", "minha", "coração",
        "eu", "que", "um", "uma", "com", "para", "pra", "por", "em", "no", "na", "nos", "nas",
        "ele", "ela", "amor", "vida", "noite", "saudade", "quero", "te", "mais", "mas", "tudo",
        "quando", "já", "só", "é", "lá", "aqui", "sem", "sou", "vou", "bem", "muito", "nós",
        "de", "se", "me",
    ),
    "fr": (
        "le", "la", "les", "un", "une", "des", "du", "de", "je", "tu", "il", "elle", "nous",
        "vous", "mon", "ma", "mes", "ton", "ta", "amour", "pas", "et", "est", "pour", "avec",
        "dans", "sur", "qui", "que", "ce", "cette", "c'est", "j'ai", "ne", "plus", "mais",
        "comme", "tout", "toi", "moi", "vie", "coeur", "cœur", "nuit", "jamais", "encore",
        "sans", "être", "aime", "alors", "on", "en", "se", "me", "rien", "oublier", "danse",
    ),
    "it": (
        "il", "lo", "la", "le", "gli", "i", "un", "una", "di", "che", "amore", "mio", "mia",
        "non", "per", "con", "e", "è", "sono", "io", "tu", "ti", "mi", "ci", "vita", "cuore",
        "notte", "ma", "più", "come", "tutto", "senza", "quando", "sempre", "solo", "anche",
        "bella", "ciao", "vorrei", "te", "in", "se", "me", "o",
    ),
    "de": (
        "der", "die", "das", "den", "dem", "ein", "eine", "ich", "du", "er", "sie", "wir", "ihr",
        "nicht", "und", "liebe", "mein", "dein", "mit", "für", "von", "zu", "ist", "bin", "was",
        "wie", "auch", "nur", "herz", "nacht", "leben", "immer", "kein", "noch", "dich", "mich",
        "dir", "mir", "wenn", "aber", "oder", "hallo", "hast", "in", "es",
    ),
}

# Parts of a title that say nothing about its language.
NOISE_TOKENS: frozenset[str] = frozenset(
    {
        "feat", "ft", "featuring", "remix", "live", "version", "remastered", "remaster", "edit",
        "mix", "radio", "extended", "original", "acoustic", "instrumental", "demo", "bonus",
        "vs", "x", "official", "video", "audio", "lyrics", "mono", "stereo", "single", "album",
    }
)

TITLE_WEIGHT = 2
ARTIST_WEIGHT = 1
# The best language needs this score, and this lead over the runner-up.
MIN_SCORE = 2
MIN_MARGIN = 1
# From this score the detection is `high`.
HIGH_SCORE = 3

_TOKEN = re.compile(r"[^\W\d_]+(?:'[^\W\d_]+)*")
_APOSTROPHES = str.maketrans({"’": "'", "ʼ": "'", "`": "'", "´": "'", "‘": "'"})


def strip_accents(text: str) -> str:
    """`text` without combining marks (`ñ` becomes `n`, `ção` becomes `cao`)."""
    decomposed = unicodedata.normalize("NFD", text)
    return unicodedata.normalize("NFC", "".join(c for c in decomposed if not unicodedata.combining(c)))


def _stopword_index() -> dict[str, tuple[str, ...]]:
    """Word -> languages that list it. Accent-less spellings of words of three
    or more letters match too ("corazon", "nao", "voce")."""
    index: dict[str, set[str]] = {}
    for language, words in STOPWORDS.items():
        for word in words:
            index.setdefault(word, set()).add(language)
            plain = strip_accents(word)
            if plain != word and len(plain) >= 3:
                index.setdefault(plain, set()).add(language)
    return {word: tuple(sorted(languages)) for word, languages in index.items()}


_STOPWORD_INDEX = _stopword_index()
_CHAR_INDEX: dict[str, tuple[tuple[str, int], ...]] = {}
for _language, _chars in CHAR_MARKERS.items():
    for _char, _points in _chars.items():
        _CHAR_INDEX[_char] = (*_CHAR_INDEX.get(_char, ()), (_language, _points))


def tokenize(text: str) -> list[str]:
    """Casefolded word tokens of `text` (apostrophes kept inside a word), without noise."""
    folded = unicodedata.normalize("NFC", text).translate(_APOSTROPHES).casefold()
    return [t for t in _TOKEN.findall(folded) if t not in NOISE_TOKENS]


def _word_points(token: str) -> Counter[str]:
    """Points each language earns from one token without apostrophes logic."""
    points: Counter[str] = Counter()
    for language in _STOPWORD_INDEX.get(token, ()):
        points[language] += 1
    chars: dict[str, int] = {}
    for char in set(token):
        for language, value in _CHAR_INDEX.get(char, ()):
            chars[language] = max(chars.get(language, 0), value)
    points.update(chars)
    for language, suffixes in SUFFIX_MARKERS.items():
        for suffix, value in suffixes:
            if token.endswith(suffix) and len(token) > len(suffix):
                points[language] += value
                break
    return points


def token_points(token: str) -> Counter[str]:
    """Points each language earns from one token (see the module docstring)."""
    points = _word_points(token)
    if "'" in token:
        prefix, _, rest = token.partition("'")
        for language in ELISIONS.get(prefix + "'", ()):
            points[language] += 1
        if rest:
            points.update(_word_points(rest))
    return points


def punctuation_points(text: str) -> Counter[str]:
    """Points each language earns from its distinctive punctuation in `text`."""
    points: Counter[str] = Counter()
    for language, chars in PUNCTUATION_MARKERS.items():
        found = [value for char, value in chars.items() if char in text]
        if found:
            points[language] = max(found)
    return points


def latin_scores(title: str, artist: str) -> Counter[str]:
    """Score of every language for a mostly Latin title and artist."""
    scores: Counter[str] = Counter()
    for text, weight in ((title, TITLE_WEIGHT), (artist, ARTIST_WEIGHT)):
        for language, points in punctuation_points(text).items():
            scores[language] += points * weight
        for token in tokenize(text):
            for language, points in token_points(token).items():
                scores[language] += points * weight
    return scores


def _by_markers(title: str, artist: str) -> Detection | None:
    ranked = latin_scores(title, artist).most_common()
    ranked.sort(key=lambda item: (-item[1], item[0]))
    if not ranked:
        return None
    best_language, best = ranked[0]
    runner_up = ranked[1][1] if len(ranked) > 1 else 0
    if best < MIN_SCORE or best - runner_up < MIN_MARGIN:
        return None
    return Detection(best_language, "high" if best >= HIGH_SCORE else "low")


# --------------------------------------------------------------------------
# Step 3: tags
# --------------------------------------------------------------------------

# Language-associated genres and tags, always low confidence. Sources: the
# canonical genres and aliases of `app.dataset.heuristics`, the Deezer `/genre`
# list (Latino, Reggaetón, Cumbia, Música Brasileña, Música de La India), and the
# `primaryGenreName` values iTunes returns for language storefronts. Genres that
# do not identify one language are left out on purpose (Deezer "Música Asiática"
# is Korean, Japanese and Chinese). English has no tags: it is the default.
# Keys are compared without case, accents, spaces, hyphens and slashes.
TAG_LANGUAGE_PRIORS: dict[str, tuple[str, ...]] = {
    "es": (
        "latin", "latino", "latin music", "latin pop", "latin urban", "reggaeton", "reggaetón",
        "urbano latino", "música mexicana", "regional mexicano", "salsa", "bachata", "cumbia",
        "merengue", "flamenco", "tango", "corrido", "trap latino", "pop in spanish",
    ),
    "pt": (
        "sertanejo", "mpb", "bossa nova", "forró", "brazilian", "música brasileña",
        "música brasileira", "pagode", "samba", "axé", "funk brasileiro", "brazilian pop",
    ),
    "fr": ("chanson", "chanson française", "variété française", "french pop", "rap français"),
    "it": ("canzone italiana", "italian pop", "cantautori", "musica italiana", "pop italiano"),
    "de": ("schlager", "deutschrap", "german pop", "neue deutsche welle", "volksmusik"),
    "ja": ("j-pop", "j-rock", "j-rap", "anime", "city pop", "enka", "visual kei"),
    "ko": ("k-pop", "k-rap", "k-rock", "k-hip hop", "trot"),
    "zh": ("c-pop", "mandopop", "cantopop", "cantopop/hk-pop", "chinese pop", "chinese rock"),
    "ru": ("russian pop", "russian rock", "russian rap", "русский рок"),
    "ar": ("arabic", "arabic pop", "arabic music", "egyptian pop", "khaleeji", "raï"),
    "hi": (
        "bollywood", "indian pop", "indian", "hindi pop", "filmi", "indian folk",
        "música de la india", "desi",
    ),
}


def _tag_key(tag: str) -> str:
    return re.sub(r"[\s\-_/]+", "", strip_accents(tag.casefold()))


_TAG_INDEX: dict[str, str] = {
    _tag_key(tag): language for language, tags in TAG_LANGUAGE_PRIORS.items() for tag in tags
}


def _by_tags(tags: Iterable[str]) -> Detection | None:
    """The language most tags point to, or None without a clear lead."""
    votes: Counter[str] = Counter()
    for tag in tags:
        language = _TAG_INDEX.get(_tag_key(tag))
        if language is not None:
            votes[language] += 1
    ranked = sorted(votes.items(), key=lambda item: (-item[1], item[0]))
    if not ranked:
        return None
    if len(ranked) > 1 and ranked[0][1] == ranked[1][1]:
        return None
    return Detection(ranked[0][0], "low")


# --------------------------------------------------------------------------
# Detection
# --------------------------------------------------------------------------


def detect_language(title: str, artist: str, tags: Iterable[str] = ()) -> Detection:
    """The language of a track, from its title, artist and tags. Pure and deterministic.

    See the module docstring for the three steps and their limits.
    """
    counts = count_scripts(f"{title} {artist}")
    by_script = _by_script(counts)
    if by_script is not None:
        return by_script
    letters = sum(counts.values())
    if letters and counts["latin"] * 2 >= letters:
        by_markers = _by_markers(title, artist)
        if by_markers is not None:
            return by_markers
    return _by_tags(tags) or NO_LANGUAGE


# --------------------------------------------------------------------------
# The language pool
# --------------------------------------------------------------------------


class LanguageTier(StrEnum):
    """How a track stands against the language pool. See `LanguagePool.tier`."""

    IN = "in"
    UNKNOWN = "unknown"
    OUT = "out"


# Tier order of the fill: `in`, then `unknown`, then `out`.
TIER_ORDER: tuple[LanguageTier, ...] = (LanguageTier.IN, LanguageTier.UNKNOWN, LanguageTier.OUT)

# Genres tied to specific languages. A genre missing here fits every language.
# Plot Twist uses it: contrasting genres that fit none of the selected languages
# rank below the ones that do.
GENRE_LANGUAGES: dict[str, frozenset[str]] = {
    "latin": frozenset({"es", "pt"}),
}


@dataclass(frozen=True)
class LanguagePool:
    """The languages the user allows for Side B. An empty pool is "Any language"."""

    codes: frozenset[str] = frozenset()

    @classmethod
    def of(cls, codes: Iterable[str]) -> "LanguagePool":
        return cls(frozenset(codes))

    @property
    def restricted(self) -> bool:
        return bool(self.codes)

    @property
    def accepts_unknown(self) -> bool:
        """Whether an undetected language still counts (the pool has a Latin-script one).

        Undetected titles are mostly unmarked Latin-script ones, so a pool of
        only non-Latin languages treats them as out of the pool.
        """
        return bool(self.codes & LATIN_LANGUAGES)

    def tier(self, language: str | None) -> LanguageTier:
        """`in`: detected and allowed. `unknown`: not detected and the pool has a
        Latin-script language. `out`: detected and not allowed, or not detected
        in a pool without a Latin-script language.

        Without a restriction every track is `in` when detected and `unknown`
        when not (nothing is ever `out`).
        """
        if not self.restricted:
            return LanguageTier.IN if language is not None else LanguageTier.UNKNOWN
        if language is None:
            return LanguageTier.UNKNOWN if self.accepts_unknown else LanguageTier.OUT
        return LanguageTier.IN if language in self.codes else LanguageTier.OUT

    def fits_genres(self, genres: Iterable[str]) -> bool:
        """Whether a track with these canonical genres suits the pool (Plot Twist ranking).

        True without a restriction, without genres, and when any of its genres
        is not tied to a language or is tied to a selected one. False only when
        every genre it has is tied to languages that are all unselected.
        """
        listed = list(genres)
        if not self.restricted or not listed:
            return True
        for genre in listed:
            languages = GENRE_LANGUAGES.get(genre)
            if languages is None or languages & self.codes:
                return True
        return False

    def label(self) -> str:
        """`any`, or the selected codes in display order (`en,es`). For logs."""
        if not self.restricted:
            return "any"
        return ",".join(code for code in SUPPORTED_LANGUAGES if code in self.codes)


ANY_LANGUAGE = LanguagePool()


@dataclass(frozen=True)
class LanguageCounts:
    """How many tracks fall in each tier. `in_pool + unknown + out_of_pool` is the total."""

    in_pool: int = 0
    unknown: int = 0
    out_of_pool: int = 0


def count_tiers(languages: Iterable[str | None], pool: LanguagePool) -> LanguageCounts:
    counts: Counter[LanguageTier] = Counter(pool.tier(language) for language in languages)
    return LanguageCounts(
        in_pool=counts[LanguageTier.IN],
        unknown=counts[LanguageTier.UNKNOWN],
        out_of_pool=counts[LanguageTier.OUT],
    )
