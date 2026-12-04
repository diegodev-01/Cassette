"""Language-oriented live sources for Side B (see design.md "Language pool").

When the user restricts Side B to some languages, the live pool adds a few
lookups that lean toward those languages, next to the intent sources (which are
never replaced). Each source is one request on the provider budget.

The table was built from live checks (Deezer `/genre`, Audius trending, iTunes
`attribute=genreTerm`):

* Deezer has charts for Latino (197), Reggaetón (122), Cumbia (71), Música
  Brasileña (75) and Música Asiática (16: K-pop, Japanese, Chinese). It has none
  for French, German, Italian, Russian or Arabic, and the India chart (81) holds
  a single track.
* Audius trending has a `Latin` genre and no other language genre.
* iTunes answers a genre term with relevant playable songs for Spanish
  ("reggaeton"), Portuguese ("sertanejo"), Korean ("k-pop"), Japanese ("j-pop"
  in the `jp` storefront, with native-script titles), Chinese ("mandopop"),
  Russian ("russian pop"), Arabic ("arabic pop"), Hindi ("hindi pop"), and, in
  the storefront of the country, French ("chanson"), Italian ("pop italiano")
  and German ("schlager"). English needs no source.

`genre` is the canonical genre (`GENRE_PRIORS` key) the picks inherit for their
mood estimate and genre quotas. Notes never name it: a language pick found in the
latin chart says nothing about a metal Side A, so its note stays generic.

Pure module: no I/O. Choices go through the `random.Random` the caller passes.
"""

import random
from collections.abc import Collection
from dataclasses import dataclass
from typing import Literal

from app.recommender.language import SUPPORTED_LANGUAGES, LanguagePool

SourceKind = Literal["chart", "trending", "itunes"]

# Most requests language sources may take in one pool, and the share of what is
# left of the budget (after the intent genre sources) they may use at most:
# `min(LANGUAGE_REQUESTS_MAX, remaining // LANGUAGE_BUDGET_DIVISOR)`. With the
# default cap of 20 that is 3, and 2 for a replacement (cap 10).
LANGUAGE_REQUESTS_MAX = 3
LANGUAGE_BUDGET_DIVISOR = 3


@dataclass(frozen=True)
class LanguageSource:
    """One lookup: a Deezer chart (`key` is a canonical genre or a regional chart
    name), an Audius trending list (`key` is a canonical genre) or an iTunes genre
    term (`key`), optionally in one storefront `country`."""

    kind: SourceKind
    key: str
    genre: str
    country: str | None = None


LANGUAGE_SOURCES: dict[str, tuple[LanguageSource, ...]] = {
    "es": (
        LanguageSource("chart", "latin", "latin"),
        LanguageSource("itunes", "reggaeton", "latin"),
        LanguageSource("trending", "latin", "latin"),
        LanguageSource("chart", "reggaeton", "latin"),
        LanguageSource("chart", "cumbia", "latin"),
    ),
    "pt": (
        LanguageSource("chart", "brazilian", "latin"),
        LanguageSource("itunes", "sertanejo", "latin"),
    ),
    "fr": (LanguageSource("itunes", "chanson", "pop", "fr"),),
    "it": (LanguageSource("itunes", "pop italiano", "pop", "it"),),
    "de": (LanguageSource("itunes", "schlager", "pop", "de"),),
    "ja": (
        LanguageSource("itunes", "j-pop", "pop", "jp"),
        LanguageSource("chart", "asian", "pop"),
    ),
    "ko": (
        LanguageSource("chart", "asian", "pop"),
        LanguageSource("itunes", "k-pop", "pop"),
    ),
    "zh": (
        LanguageSource("itunes", "mandopop", "pop"),
        LanguageSource("chart", "asian", "pop"),
    ),
    "ru": (LanguageSource("itunes", "russian pop", "pop"),),
    "ar": (LanguageSource("itunes", "arabic pop", "pop"),),
    "hi": (LanguageSource("itunes", "hindi pop", "pop"),),
}


def language_budget(remaining_requests: int) -> int:
    """How many requests language sources may take of `remaining_requests`."""
    return max(0, min(LANGUAGE_REQUESTS_MAX, remaining_requests // LANGUAGE_BUDGET_DIVISOR))


def choose_language_sources(
    pool: LanguagePool,
    rng: random.Random,
    budget: int,
    skip: Collection[tuple[str, str]] = (),
) -> list[LanguageSource]:
    """Up to `budget` sources for the pool's languages, one language at a time.

    Languages are visited in a random order (one `rng.sample`), and each round
    takes the next source of every language, so each selected language gets its
    first source before any gets a second. `skip` holds `(kind, key)` pairs that
    the intent sources already cover (they would repeat a request). Languages
    without a source (English) contribute nothing. Never repeats a source.
    """
    if budget <= 0 or not pool.restricted:
        return []
    languages = [c for c in SUPPORTED_LANGUAGES if c in pool.codes and c in LANGUAGE_SOURCES]
    languages = rng.sample(languages, len(languages))
    queues = [
        [s for s in LANGUAGE_SOURCES[code] if (s.kind, s.key) not in skip] for code in languages
    ]
    chosen: list[LanguageSource] = []
    while len(chosen) < budget and any(queues):
        for queue in queues:
            while queue and queue[0] in chosen:
                queue.pop(0)
            if queue and len(chosen) < budget:
                chosen.append(queue.pop(0))
    return chosen
