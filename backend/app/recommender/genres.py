"""Genre awareness for Side B (see design.md "Side B Engine").

Mood distance alone can rank a dark electronic row above a metal one for a
metal Side A. This module adds the genre side:

* `GENRE_RELATIONS`: which canonical genres sit next to each other.
* `GenreProfile`: the weighted genres of a Side A.
* `GenreProfile.match`: the affinity and bucket (`same`, `related`, `other`) of
  a candidate row. The engine fills Same Vibe and Deep Cut by proportional
  genre quota, then `related`, then `other` (see `app.recommender.quotas`).

Pure module: no I/O. Canonical genres are the keys of `GENRE_PRIORS`; a tag
maps to them with `app.dataset.heuristics.canonical_genres`. Moods are not
genres.
"""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from enum import StrEnum

# Pairs of canonical genres that sit next to each other. Hand-set, like the
# genre priors. Each pair is listed once: `GENRE_RELATIONS` is derived from it
# and is symmetric by construction. Every name must be a key of `GENRE_PRIORS`
# (a test checks it).
_RELATED_PAIRS: tuple[tuple[str, str], ...] = (
    ("metal", "rock"),
    ("rock", "alternative"),
    ("metal", "alternative"),
    ("hip-hop", "r&b"),
    ("r&b", "jazz"),
    ("folk", "acoustic"),
    ("ambient", "classical"),
    ("electronic", "pop"),
    ("latin", "reggae"),
    ("latin", "pop"),
)


def _symmetric(pairs: Iterable[tuple[str, str]]) -> dict[str, frozenset[str]]:
    related: dict[str, set[str]] = {}
    for a, b in pairs:
        related.setdefault(a, set()).add(b)
        related.setdefault(b, set()).add(a)
    return {genre: frozenset(others) for genre, others in related.items()}


# Genre -> the genres related to it. Symmetric: `b in GENRE_RELATIONS[a]` if and
# only if `a in GENRE_RELATIONS[b]`. A genre is not related to itself (that is
# a direct match). Genres with no entry have no related genre.
GENRE_RELATIONS: dict[str, frozenset[str]] = _symmetric(_RELATED_PAIRS)

# A related genre counts half as much as a shared one.
RELATED_WEIGHT = 0.5


class Bucket(StrEnum):
    """How close a candidate's genres are to the Side A genre profile."""

    SAME = "same"
    RELATED = "related"
    OTHER = "other"


# Order of the buckets: `same` genres first, then `related`, then `other`.
BUCKET_ORDER: dict[Bucket, int] = {Bucket.SAME: 0, Bucket.RELATED: 1, Bucket.OTHER: 2}


@dataclass(frozen=True)
class GenreMatch:
    """What the notes may say about a candidate's genre.

    * `bucket`: `same`, `related` or `other` for Same Vibe and Deep Cut. None
      for Plot Twist, which does not tier by genre.
    * `genre`: the candidate's genre the note names. It is always one of the
      candidate's own canonical genres: the shared one (`same`), the related one
      (`related`) or, for Plot Twist, its main one. None when there is no such
      genre (`other`, or a candidate without genres).
    * `side_a_genre`: the Side A genre the note refers to: the shared genre
      (`same`), the related one (`related`) or the top Side A genre.
    * `affinity`: 0..1, `min(1, direct + related)`.
    """

    bucket: Bucket | None
    genre: str | None
    side_a_genre: str | None
    affinity: float = 0.0


@dataclass(frozen=True)
class GenreProfile:
    """Weighted distribution over the canonical genres of a Side A.

    `weights` sum to 1, or are empty. An empty profile turns genre re-ranking
    off (it is falsy).
    """

    weights: Mapping[str, float]

    def __bool__(self) -> bool:
        return bool(self.weights)

    @classmethod
    def empty(cls) -> "GenreProfile":
        return cls({})

    @classmethod
    def from_tracks(
        cls, tracks: Iterable[tuple[frozenset[str], float]]
    ) -> "GenreProfile":
        """Profile from (genres, weight) per Side A track.

        A track's weight is split evenly across its genres, so a track adds its
        whole weight once whatever the number of genres. A track without
        genres, or with a weight of 0, adds nothing. The result is normalized
        to sum to 1, and empty when nothing was added.
        """
        totals: dict[str, float] = {}
        for genres, weight in tracks:
            if not genres or weight <= 0:
                continue
            share = weight / len(genres)
            for genre in sorted(genres):
                totals[genre] = totals.get(genre, 0.0) + share
        total = sum(totals.values())
        if total <= 0:
            return cls.empty()
        return cls({genre: value / total for genre, value in totals.items()})

    def top(self, n: int | None = None) -> list[tuple[str, float]]:
        """The `n` heaviest genres as (genre, weight), ties by name."""
        ranked = sorted(self.weights.items(), key=lambda item: (-item[1], item[0]))
        return ranked if n is None else ranked[:n]

    @property
    def top_genre(self) -> str | None:
        top = self.top(1)
        return top[0][0] if top else None

    def match(self, genres: frozenset[str]) -> GenreMatch:
        """Affinity and bucket of a candidate with the given canonical genres.

        * `direct`: sum of the profile weights of the genres it shares.
        * `related`: `RELATED_WEIGHT` times the sum of the weights of the
          profile genres related to any of its genres. A profile genre counts
          once, however many of the candidate's genres it relates to, and not
          at all when the candidate already shares it.
        * `affinity = min(1, direct + related)`.
        * `same` if `direct > 0`, `related` if only `related > 0`, else `other`.
        """
        weights = self.weights
        shared = sorted(g for g in genres if g in weights)
        direct = sum(weights[g] for g in shared)
        if shared:
            genre = min(shared, key=lambda g: (-weights[g], g))
            return GenreMatch(
                Bucket.SAME, genre, genre, min(1.0, direct + self._related(genres))
            )

        # (profile genre, candidate genre) pairs, so the note can name both.
        pairs = sorted(
            {
                (side_a, own)
                for own in genres
                for side_a in GENRE_RELATIONS.get(own, ())
                if side_a in weights
            }
        )
        if pairs:
            side_a, own = min(pairs, key=lambda p: (-weights[p[0]], p[0], p[1]))
            return GenreMatch(
                Bucket.RELATED, own, side_a, min(1.0, self._related(genres))
            )
        return GenreMatch(Bucket.OTHER, None, self.top_genre, 0.0)

    def _related(self, genres: frozenset[str]) -> float:
        related = {
            side_a
            for own in genres
            for side_a in GENRE_RELATIONS.get(own, ())
            if side_a in self.weights and side_a not in genres
        }
        return RELATED_WEIGHT * sum(self.weights[g] for g in sorted(related))

    def twist_match(self, genres: frozenset[str]) -> GenreMatch:
        """Match for Plot Twist notes: no bucket, only the genres to compare.

        `genre` is the top Side A genre when the candidate has it (the track
        "stays" in it), else the candidate's main genre (the heaviest in the
        profile, then by name), or None when it has no genre.
        """
        top = self.top_genre
        if top is not None and top in genres:
            return GenreMatch(None, top, top)
        main = min(genres, key=lambda g: (-self.weights.get(g, 0.0), g), default=None)
        return GenreMatch(None, main, top)
