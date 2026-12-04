"""Proportional genre quotas for Same Vibe and Deep Cut (see design.md "Side B Engine").

A tiered fill that puts every candidate sharing any Side A genre into one bucket
lets mood decide everything: a Slipknot + Dua Lipa Side A came back all pop. This
module splits the `limit` slots across the Side A genres in proportion to their
weights, then fills each genre from its own candidates.

* `apportion` and `genre_quotas`: the integer math (largest remainder, with a
  minimum share for the genres that matter).
* `fill_by_quota`: the fill itself. Same genre first, per quota. Slots a genre
  cannot use go to the other Side A genres. Then `related`, then `other`.

Pure module: no I/O, deterministic. Ties always break by weight, then name.
"""

import math
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Protocol

from app.recommender.genres import GENRE_RELATIONS, Bucket, GenreMatch, GenreProfile

# A Side A genre with at least this weight gets at least one slot, when `limit`
# allows it.
MIN_GENRE_SHARE = 0.15

# Float slack when flooring and comparing remainders, so 0.5 * 5 = 2.5 ties
# exactly like it does on paper.
_EPSILON = 1e-9

Candidate = tuple[int, float]  # (row position, score)


class PositionView(Protocol):
    """What the fill needs to know about a candidate position.

    `VectorIndex` is one (the dataset rows). Live selection passes a view over
    its pool, so both paths share the same quota logic.
    """

    def artist_key_at(self, position: int) -> str: ...

    def genres_at(self, position: int) -> frozenset[str]: ...


def apportion(weights: Mapping[str, float], slots: int) -> dict[str, int]:
    """Split `slots` across `weights` with the largest-remainder method.

    Each genre gets `floor(slots * w / sum(w))`. The slots left go one each to
    the largest fractional remainders, ties by heavier weight, then by name.
    The result always adds up to `slots` (all zeros without slots or weight).
    """
    total = sum(weights.values())
    if slots <= 0 or total <= 0:
        return dict.fromkeys(weights, 0)
    raw = {genre: slots * weight / total for genre, weight in weights.items()}
    quotas = {genre: math.floor(value + _EPSILON) for genre, value in raw.items()}
    leftover = slots - sum(quotas.values())
    order = sorted(
        weights,
        key=lambda g: (-round(raw[g] - quotas[g], 9), -weights[g], g),
    )
    for genre in order[:leftover]:
        quotas[genre] += 1
    return quotas


def genre_quotas(weights: Mapping[str, float], limit: int) -> dict[str, int]:
    """Integer quotas per Side A genre over `limit` slots.

    Largest remainder first. Then every genre with a weight of at least
    `MIN_GENRE_SHARE` that got 0 takes one slot from the genre holding the most
    (ties: the lighter one, then the later name), as long as a donor can spare
    one without dropping a protected genre to 0. The rule is skipped when
    `limit` is smaller than the number of protected genres.
    """
    quotas = apportion(weights, limit)
    protected = sorted(
        (g for g, w in weights.items() if w >= MIN_GENRE_SHARE - _EPSILON),
        key=lambda g: (-weights[g], g),
    )
    if limit < len(protected):
        return quotas
    for genre in protected:
        if quotas[genre] > 0:
            continue
        donors = [
            g
            for g, q in quotas.items()
            if g != genre and (q > 1 or (q == 1 and g not in protected))
        ]
        if not donors:
            break
        donor = max(donors, key=lambda g: (quotas[g], -weights[g], g))
        quotas[donor] -= 1
        quotas[genre] += 1
    return quotas


@dataclass
class _Lane:
    """The candidates assigned to one Side A genre, best first."""

    genre: str
    weight: float
    items: list[Candidate]
    cursor: int = 0
    picks: list[Candidate] = field(default_factory=list)


@dataclass(frozen=True)
class QuotaFill:
    """The picks in selection order, and what the fill had to do.

    * `exact`: every genre got its own quota, and nothing came from `related`
      or `other`. Only then are the picks the final answer for the pool that was
      searched: otherwise a genre may have more candidates beyond the pool.
    * `per_genre`: the picks assigned to each Side A genre.
    """

    picked: list[Candidate]
    exact: bool
    per_genre: dict[str, int]


def fill_by_quota(
    ranked: Sequence[Candidate],
    matches: Mapping[int, GenreMatch],
    genre_profile: GenreProfile,
    vector_index: PositionView,
    per_artist: int,
    limit: int,
    taken_before: Mapping[str, int] | None = None,
) -> QuotaFill:
    """Fill up to `limit` picks from `ranked` by genre quota.

    `ranked` is best first by the intent's score, with the intent's filters
    already applied. `matches` gives each candidate's bucket and, for `same`,
    its assigned genre: the Side A genre it shares with the highest weight.

    1. Each Side A genre takes its best candidates up to its quota.
    2. Slots a genre cannot use go to the Side A genres that still have
       candidates, split by weight with largest remainder. This repeats until
       no genre can take more.
    3. `related` candidates fill what is left, those related to a genre that ran
       short first. Then `other`.

    The per-artist cap is shared by every step. `taken_before` seeds it with the
    tracks an artist already has on the side (an earlier language tier).

    The picks come back in selection order: the Side A genres merged in
    proportion to the picks each one made (so any prefix follows the weights),
    then `related`, then `other`. Inside a genre the order is the ranking.
    """
    weights = genre_profile.weights
    lanes = {g: _Lane(g, weights[g], []) for g in weights}
    related: list[Candidate] = []
    other: list[Candidate] = []
    for item in ranked:
        match = matches[item[0]]
        if match.bucket is Bucket.SAME:
            assert match.genre is not None
            lanes[match.genre].items.append(item)
        elif match.bucket is Bucket.RELATED:
            related.append(item)
        else:
            other.append(item)

    taken: Counter[str] = Counter(taken_before or {})

    def take(items: Sequence[Candidate], start: int, wanted: int) -> tuple[list[Candidate], int]:
        """Take up to `wanted` that pass the artist cap from `items[start:]`.

        Returns the picks and the new cursor. A skipped candidate stays
        skipped: the caps only tighten.
        """
        got: list[Candidate] = []
        cursor = start
        while len(got) < wanted and cursor < len(items):
            artist = vector_index.artist_key_at(items[cursor][0])
            if taken[artist] < per_artist:
                taken[artist] += 1
                got.append(items[cursor])
            cursor += 1
        return got, cursor

    def has_more(lane: _Lane) -> bool:
        while lane.cursor < len(lane.items):
            artist = vector_index.artist_key_at(lane.items[lane.cursor][0])
            if taken[artist] < per_artist:
                return True
            lane.cursor += 1
        return False

    def lane_order(names: Sequence[str]) -> list[_Lane]:
        return [lanes[g] for g in sorted(names, key=lambda g: (-weights[g], g))]

    def total() -> int:
        return sum(len(lane.picks) for lane in lanes.values())

    quotas = genre_quotas(weights, limit)

    # 1. Each genre up to its quota.
    for lane in lane_order(list(lanes)):
        got, lane.cursor = take(lane.items, lane.cursor, quotas[lane.genre])
        lane.picks.extend(got)
    short = [g for g, lane in lanes.items() if len(lane.picks) < quotas[g]]
    exact = not short

    # 2. Unused slots go to the genres that still have candidates.
    while total() < limit:
        eligible = [lane.genre for lane in lanes.values() if has_more(lane)]
        if not eligible:
            break
        shares = apportion({g: weights[g] for g in eligible}, limit - total())
        progressed = False
        for lane in lane_order(eligible):
            got, lane.cursor = take(lane.items, lane.cursor, shares[lane.genre])
            lane.picks.extend(got)
            progressed = progressed or bool(got)
        if not progressed:
            break
    exact = exact and all(len(lane.picks) == quotas[g] for g, lane in lanes.items())

    # 3. `related`, relatives of the genres that ran short first, then `other`.
    tail: list[Candidate] = []
    if total() < limit:
        exact = False
        remaining = list(related)
        ordered: list[Candidate] = []
        for lane in lane_order(short):
            near = GENRE_RELATIONS.get(lane.genre, frozenset())
            ordered.extend(
                item for item in remaining if vector_index.genres_at(item[0]) & near
            )
            remaining = [i for i in remaining if not vector_index.genres_at(i[0]) & near]
        ordered.extend(remaining)
        for pool in (ordered, other):
            if total() + len(tail) >= limit:
                break
            got, _ = take(pool, 0, limit - total() - len(tail))
            tail.extend(got)

    # Selection order: genres merged by proportion, then the tail.
    merged = sorted(
        (
            ((index + 0.5) / len(lane.picks), -lane.weight, lane.genre, item)
            for lane in lanes.values()
            for index, item in enumerate(lane.picks)
        ),
        key=lambda entry: entry[:3],
    )
    picked = [entry[3] for entry in merged] + tail
    return QuotaFill(
        picked=picked,
        exact=exact,
        per_genre={g: len(lane.picks) for g, lane in lanes.items() if lane.picks},
    )
