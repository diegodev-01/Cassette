"""Scoring and randomized selection of live picks (see design.md "Side B Engine").

Live picks are scored like the dataset rows of the same intent:

* Same Vibe: distance to the Side A profile vector.
* Deep Cut: that distance plus `OBSCURITY_WEIGHT` times the pick's popularity
  percentile in the pool (Deezer `rank` or Audius plays, per source), so less
  popular tracks score better.
* Plot Twist: distance to the profile with the valence flipped.

Selection is random but favours good scores. Inside each quota bucket, picks
are drawn without replacement with weight `exp(-score / LIVE_TEMPERATURE)`.
The weights are relative to the best score, so only differences matter.

`LIVE_TEMPERATURE` is the knob. At 0.15 a pick 0.15 farther than the best is
`e` (2.7) times less likely to be drawn first, and one 0.45 farther is 20 times
less likely: the sample stays near the profile but changes from one request to
the next. A lower value would make the output nearly deterministic, a higher one
nearly uniform.

Same Vibe and Deep Cut then fill by the proportional genre quotas of
`app.recommender.quotas`, with the same artist caps (2, or 1 for Deep Cut) as
the dataset path. Plot Twist ignores genre.

A restricted language pool (`LanguagePool`) splits the drawn order by tier and
runs that fill on each tier in turn: `in`, then `unknown` for the slots left
(artist counts carry over), and `out` on its own for the reserve. Plot Twist
moves picks whose genres fit none of the selected languages behind the others of
their tier. The returned list is `in`, `unknown`, then `out`.

Drawing without replacement uses an exponential race: every pick gets
`-ln(1 - u) / weight` for a uniform `u`, and the picks are taken in increasing
order. That is the same as drawing one at a time without replacement, and it
makes a bucket's order independent of the other buckets, which the quota fill
relies on. Every `u` comes from the injected `random.Random`, assigned in
`track_id` order so that a seed fixes the result whatever the pool order.
"""

import math
import random
from collections import Counter
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import replace

import numpy as np

from app.aggregator.dedup import dedup_key, is_playable
from app.recommender.engine import OBSCURITY_WEIGHT, per_artist_cap
from app.recommender.genres import GenreProfile
from app.recommender.index import artist_key
from app.recommender.language import ANY_LANGUAGE, TIER_ORDER, LanguagePool, LanguageTier
from app.recommender.live_pool import LivePick, popularity_percentiles
from app.recommender.models import Intent
from app.recommender.quotas import fill_by_quota
from app.recommender.vectors import Vector, row_vector

# Softness of the weighted draw. See the module docstring.
LIVE_TEMPERATURE = 0.15

# Weights never go below this, so a very distant pick still has a chance and
# `1 / weight` stays finite.
_MIN_WEIGHT = 1e-12


def _usable(key: tuple[str, str]) -> bool:
    return bool(key[0]) and bool(key[1])


def score_picks(
    picks: Sequence[LivePick],
    intent: Intent,
    query_vector: Vector,
    default_danceability: float,
) -> list[float]:
    """The intent score of each pick (lower is better)."""
    scores = [
        float(np.linalg.norm(row_vector(p.candidate.row, default_danceability) - query_vector))
        for p in picks
    ]
    if intent is Intent.DEEP_CUT_DISCOVERY:
        percentiles = popularity_percentiles(picks)
        scores = [s + OBSCURITY_WEIGHT * pct for s, pct in zip(scores, percentiles, strict=True)]
    return scores


def sampling_weights(scores: Sequence[float], temperature: float = LIVE_TEMPERATURE) -> list[float]:
    """`exp(-(score - best) / temperature)` for each score, at least `_MIN_WEIGHT`."""
    if not scores:
        return []
    best = min(scores)
    return [max(math.exp(-(s - best) / temperature), _MIN_WEIGHT) for s in scores]


def weighted_order(
    weights: Sequence[float], keys: Sequence[str], rng: random.Random
) -> list[int]:
    """Positions in a random order where heavier weights tend to come first.

    This is a draw without replacement with probability proportional to the
    weight. `keys` (one per position, `track_id` for picks) fix which uniform
    number each position gets, so the result depends on the seed and the set of
    picks only, not on the order they arrived in.
    """
    positions = sorted(range(len(weights)), key=lambda i: keys[i])
    times: dict[int, float] = {}
    for position in positions:
        u = rng.random()
        times[position] = -math.log1p(-u) / weights[position]
    return sorted(range(len(weights)), key=lambda i: (times[i], keys[i]))


class _PoolView:
    """A `PositionView` over the live picks, for the shared quota fill."""

    def __init__(self, picks: Sequence[LivePick]) -> None:
        self._artists = [artist_key(p.track.artist) for p in picks]
        self._genres = [
            p.candidate.live.inferred_genres if p.candidate.live is not None else frozenset()
            for p in picks
        ]

    def artist_key_at(self, position: int) -> str:
        return self._artists[position]

    def genres_at(self, position: int) -> frozenset[str]:
        return self._genres[position]


def eligible_picks(
    picks: Sequence[LivePick],
    blocked_ids: Collection[str] = (),
    blocked_keys: Collection[tuple[str, str]] = (),
) -> list[LivePick]:
    """The playable picks that are not blocked and not repeated, in pool order.

    A pick is dropped when its `track_id` is in `blocked_ids`, when its
    `dedup_key` is in `blocked_keys`, or when an earlier pick has the same
    `track_id` or `dedup_key`.
    """
    seen_ids = set(blocked_ids)
    seen_keys = set(blocked_keys)
    kept: list[LivePick] = []
    for pick in picks:
        track = pick.track
        key = dedup_key(track.artist, track.title)
        if not is_playable(track) or track.track_id in seen_ids:
            continue
        if _usable(key) and key in seen_keys:
            continue
        seen_ids.add(track.track_id)
        if _usable(key):
            seen_keys.add(key)
        kept.append(pick)
    return kept


def select_live(
    picks: Sequence[LivePick],
    intent: Intent,
    *,
    query_vector: Vector,
    default_danceability: float,
    genre_profile: GenreProfile,
    limit: int,
    rng: random.Random,
    blocked_ids: Collection[str] = (),
    blocked_keys: Collection[tuple[str, str]] = (),
    factor: Callable[[LivePick], float] | None = None,
    temperature: float = LIVE_TEMPERATURE,
    languages: LanguagePool = ANY_LANGUAGE,
) -> list[LivePick]:
    """Up to `limit` picks in sampled order, each with its score set.

    1. Drop what is blocked, unplayable or repeated (`eligible_picks`).
    2. Score and weigh the rest. `factor` multiplies a pick's weight (the
       replace endpoint uses it to prefer a tempo near the neighbours).
    3. Draw a weighted random order (see `weighted_order`).
    4. Same Vibe and Deep Cut with a Side A genre profile: fill by genre quota,
       the order inside each bucket being the draw. Otherwise take the draw in
       order. Both respect the per-artist cap of the intent.

    The order returned is the one the caller fits by: the quota merge puts the
    genres in proportion at any prefix, so fitting in order keeps the balance.

    With a restricted `languages` pool, steps 3 and 4 run per language tier (see
    the module docstring): up to `limit` picks of `in` then `unknown`, followed
    by up to `limit` of `out`. The caller fits `in` and `unknown` and keeps `out`
    as a reserve (`languages.tier(pick.candidate.language)` tells them apart).
    """
    intent = Intent(intent)
    eligible = eligible_picks(picks, blocked_ids, blocked_keys)
    if not eligible or limit <= 0:
        return []
    scores = score_picks(eligible, intent, query_vector, default_danceability)
    weights = sampling_weights(scores, temperature)
    if factor is not None:
        weights = [max(w * factor(p), _MIN_WEIGHT) for w, p in zip(weights, eligible, strict=True)]
    scored = [
        replace(p, candidate=replace(p.candidate, score=s))
        for p, s in zip(eligible, scores, strict=True)
    ]
    order = weighted_order(weights, [p.track.track_id for p in scored], rng)
    cap = per_artist_cap(intent)
    view = _PoolView(scored)

    matches = {}
    if intent is not Intent.PLOT_TWIST and genre_profile:
        matches = {
            i: genre_profile.match(
                scored[i].candidate.live.inferred_genres
                if scored[i].candidate.live is not None
                else frozenset()
            )
            for i in order
        }

    def choose(candidates: Sequence[int], want: int, taken: Mapping[str, int]) -> list[int]:
        """The fill of one tier: by genre quota, or in drawn order, under the artist cap."""
        if want <= 0:
            return []
        if matches:
            ranked = [(i, scores[i]) for i in candidates]
            fill = fill_by_quota(ranked, matches, genre_profile, view, cap, want, taken)
            return [position for position, _ in fill.picked]
        counts: Counter[str] = Counter(taken)
        chosen: list[int] = []
        for position in candidates:
            artist = view.artist_key_at(position)
            if counts[artist] >= cap:
                continue
            counts[artist] += 1
            chosen.append(position)
            if len(chosen) >= want:
                break
        return chosen

    if not languages.restricted:
        return [scored[i] for i in choose(order, limit, {})]

    def fits(position: int) -> bool:
        live = scored[position].candidate.live
        genres = live.inferred_genres if live is not None else frozenset()
        return languages.fits_genres(genres)

    result: list[int] = []
    taken: Counter[str] = Counter()
    primary = 0  # picks of the `in` and `unknown` tiers so far
    for tier in TIER_ORDER:
        part = [i for i in order if languages.tier(scored[i].candidate.language) is tier]
        if intent is Intent.PLOT_TWIST:
            part.sort(key=lambda i: not fits(i))  # stable: draw order inside each group
        chosen = choose(part, limit if tier is LanguageTier.OUT else limit - primary, taken)
        if tier is not LanguageTier.OUT:
            taken.update(view.artist_key_at(i) for i in chosen)
            primary += len(chosen)
        result.extend(chosen)
    return [scored[i] for i in result]
