"""Replace one track of a Side B (`POST /recommend-side-b/replace`).

The same live-first pipeline as `build_side_b`, for a single slot:

1. The budget is `max_side_sec` minus the other Side B tracks. Nothing longer
   fits.
2. Live: the pool is built, scored and sampled with the intent's rules, and the
   first pick that is allowed and fits wins. The sampling weight of each pick is
   also multiplied by how close its tempo is to the neighbours on the tape
   (`neighbour_factor`), half and double tempo counting as equal.
3. If live finds nothing, the dataset candidates are weighed the same way and
   resolved to playable tracks, and the first one that is allowed and fits wins.
4. Nothing fitting is not an error: `entry` is None.

Without a dataset (`catalog_available` is False) only steps 1, 2 and 4 run: the
profile comes from the cascade without the dataset tiers (see
`app.recommender.estimate`) and there is no catalog fallback.

Language pool: a restricted pool makes the pick prefer, in order, a live `in`
track, a live `unknown` one, a dataset `in`, a dataset `unknown`, and only when
none of those fits, an `out` track (live first, then the dataset). There is no
minimum fill for a single slot. See `app.recommender.language`.

Excluded, never returned: every track of the current Side B (the one being
replaced included), the Side A, and `exclude_track_ids`. An artist's tracks are
capped as in `build_side_b` (2, or 1 for Deep Cut), counting the other Side B
tracks. Genre quotas do not apply to a single slot.

The request cap is half the full one (the router builds the provider with it),
and the cache is the shared one. Only counts are logged.
"""

import asyncio
import logging
import math
import random
import secrets
import time
from collections import Counter
from collections.abc import Callable, Collection, Iterable, Sequence

import httpx

from app.aggregator.base import SourceAdapter
from app.aggregator.dedup import dedup_key
from app.config import Settings
from app.dataset import FeatureIndex, enrich_tracks
from app.models.side_b import (
    ReplaceSideBResponse,
    SideBEntry,
    replace_budget,
)
from app.models.track import Track
from app.recommender.discovery import DiscoveryProvider
from app.recommender.engine import (
    NO_DATASET_INDEX,
    catalog_available,
    per_artist_cap,
    recommend_side_b,
)
from app.recommender.estimate import Tier, resolve_side_a_track
from app.recommender.genres import GenreProfile
from app.recommender.index import VectorIndex, artist_key
from app.recommender.language import (
    ANY_LANGUAGE,
    TIER_ORDER,
    LanguagePool,
    count_tiers,
)
from app.recommender.live_select import sampling_weights, weighted_order
from app.recommender.models import (
    FallbackReason,
    Intent,
    Origin,
    ReplaceReason,
    SideBCandidate,
    SideBResult,
)
from app.recommender.resolve import (
    _MIN_CATALOG_SEC,
    LiveOutcome,
    Resolved,
    _effective,
    _entry_notes,
    _Fitter,
    _usable,
    fallback_reason,
    profile_match,
    catalog_label,
    provider_counts,
    resolve_candidates,
    run_live,
)
from app.recommender.smoothing import tempo_gap

logger = logging.getLogger(__name__)

# Live picks sampled before the first one that fits is taken.
LIVE_OVERFETCH = 20
# Dataset candidates asked from the engine, and how many are resolved.
CATALOG_CANDIDATES = 20
CATALOG_RESOLVED = 10
# BPM distance (half/double aware, averaged over the neighbours) that cuts a
# pick's weight by `e`. A gap of 8 BPM, the smooth-transition limit, keeps 59%
# of the weight, and 30 BPM keeps 14%.
NEIGHBOUR_TEMPO_SCALE_BPM = 15.0


def neighbour_factor(tempo: float, neighbour_tempos: Sequence[float]) -> float:
    """Weight factor in (0, 1]: `exp(-mean BPM gap to the neighbours / scale)`.

    `tempo_gap` counts half and double tempo as equal. 1 without neighbours.
    """
    if not neighbour_tempos:
        return 1.0
    gap = sum(tempo_gap(n, tempo) for n in neighbour_tempos) / len(neighbour_tempos)
    return math.exp(-gap / NEIGHBOUR_TEMPO_SCALE_BPM)


def _tempo_of(
    track: Track, feature_index: FeatureIndex | None, vector_index: VectorIndex
) -> tuple[float | None, bool]:
    """(tempo, whether it is an estimate) of a Side B track, from the Side A cascade."""
    resolved = resolve_side_a_track(track, feature_index, vector_index)
    if resolved is None:
        return None, True
    return resolved.point.tempo, resolved.tier is not Tier.EXACT


def _respond(
    intent: Intent,
    index: int,
    budget: int,
    result: SideBResult,
    entry: SideBEntry | None,
    fallback: FallbackReason,
    cache_hits: int,
    live_requests: int,
    languages: LanguagePool = ANY_LANGUAGE,
    catalog: bool = True,
) -> ReplaceSideBResponse:
    """The response, plus the one INFO line per request. Counts and codes only.

    `catalog` says whether the dataset was available (`catalog=available` or
    `unavailable` in the line).
    """
    mix = count_tiers([entry.language] if entry is not None else [], languages)
    logger.info(
        "side b replace: intent=%s index=%d budget=%d %s fallback=%s "
        "cache_hits=%d live_requests=%d catalog=%s "
        "languages=%s lang_in=%d lang_unknown=%d lang_out=%d",
        intent.value,
        index,
        budget,
        entry.origin.value if entry is not None else "none",
        fallback.value,
        cache_hits,
        live_requests,
        catalog_label(catalog),
        languages.label(),
        mix.in_pool,
        mix.unknown,
        mix.out_of_pool,
    )
    return ReplaceSideBResponse(
        entry=entry,
        reason=None if entry is not None else ReplaceReason.NO_REPLACEMENT,
        profile_match=profile_match(result),
        fallback_reason=fallback,
    )


def _entry(
    chosen: Resolved,
    intent: Intent,
    result: SideBResult,
    feature_index: FeatureIndex,
    previous_tempo: float | None,
    previous_estimated: bool,
) -> SideBEntry:
    """The entry for the chosen track, with its note for the position."""
    assert result.profile is not None
    [track] = enrich_tracks([chosen.track], feature_index)
    candidate = (
        _effective(chosen) if chosen.candidate.origin is Origin.CATALOG else chosen.candidate
    )
    [note] = _entry_notes([candidate], intent, result.profile, previous_tempo, previous_estimated)
    return SideBEntry(
        track=track,
        explainability_note=note,
        origin=candidate.origin,
        language=candidate.language,
    )


async def build_replacement(
    side_a: Sequence[Track],
    intent: Intent,
    max_side_sec: int,
    side_b: Sequence[Track],
    replace_index: int,
    *,
    vector_index: VectorIndex | None,
    feature_index: FeatureIndex,
    adapters: Sequence[SourceAdapter],
    client: httpx.AsyncClient,
    settings: Settings,
    live: DiscoveryProvider | None = None,
    rng: random.Random | None = None,
    exclude_track_ids: Collection[str] = (),
    languages: Iterable[str] = (),
) -> ReplaceSideBResponse:
    """A replacement for `side_b[replace_index]`, or none. Never raises for missing data.

    See the module docstring. Any exception in the live path (including
    building a live note) falls back to the dataset and logs one WARNING with
    the error class (`live_error=<Class>`).
    """
    started = time.monotonic()
    intent = Intent(intent)
    pool = LanguagePool.of(languages)
    budget = replace_budget(max_side_sec, side_b, replace_index)
    use_live = live is not None and settings.side_b_live_enabled
    catalog = catalog_available(vector_index)
    # Without a dataset: the empty index, and no feature index for the profile.
    index = vector_index if catalog and vector_index is not None else NO_DATASET_INDEX
    profile_features = feature_index if catalog else None
    # Engine: the Side A profile, and the dataset candidates for the fallback.
    result = await asyncio.to_thread(
        recommend_side_b,
        side_a,
        intent,
        vector_index,
        feature_index,
        CATALOG_CANDIDATES,
        False,
        pool,
    )
    if result.reason is not None or budget <= 0:
        # No profile to score with, or no room.
        return _respond(
            intent, replace_index, budget, result, None,
            FallbackReason.NONE if use_live else FallbackReason.LIVE_DISABLED,
            0, 0, pool, catalog,
        )

    rng = rng if rng is not None else random.Random(secrets.randbits(64))
    others = [t for i, t in enumerate(side_b) if i != replace_index]
    artists = Counter(artist_key(t.artist) for t in others)
    cap = per_artist_cap(intent)
    blocked_ids = (
        {t.track_id for t in side_a}
        | {t.track_id for t in side_b}
        | set(exclude_track_ids)
    )
    blocked_keys = {
        key for t in (*side_a, *side_b) if _usable(key := dedup_key(t.artist, t.title))
    }

    # Tempo of the neighbours, and the note's previous track.
    previous_tempo: float | None = None
    previous_estimated = False
    neighbours: list[float] = []
    if replace_index > 0:
        previous_tempo, previous_estimated = _tempo_of(
            side_b[replace_index - 1], profile_features, index
        )
    if previous_tempo is not None:
        neighbours.append(previous_tempo)
    elif result.last_tempo is not None and replace_index == 0:
        # First on the tape: smoothing starts from the Side A's last tempo.
        neighbours.append(result.last_tempo)
    if replace_index + 1 < len(side_b):
        next_tempo, _ = _tempo_of(side_b[replace_index + 1], profile_features, index)
        if next_tempo is not None:
            neighbours.append(next_tempo)

    def fitter() -> _Fitter:
        return _Fitter(side_a, budget, cap, blocked_ids, blocked_keys, artists)

    def tempo_weight(tempo: float) -> float:
        return neighbour_factor(tempo, neighbours)

    outcome = LiveOutcome()
    chosen: Resolved | None = None
    entry: SideBEntry | None = None
    fallback = FallbackReason.LIVE_DISABLED
    if use_live:
        assert live is not None
        try:
            outcome = await run_live(
                intent, side_a, live, rng, result, index, profile_features, settings,
                fitter(), LIVE_OVERFETCH, blocked_ids, blocked_keys,
                genre_profile=GenreProfile.empty(),
                factor=lambda pick: tempo_weight(pick.candidate.row.tempo),
                max_picks=1,
                languages=pool,
            )
            if outcome.fitted:
                chosen = outcome.fitted[0]
                entry = _entry(
                    chosen, intent, result, feature_index, previous_tempo, previous_estimated
                )
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - live must never fail the request
            logger.warning(
                "side b replace: live failed, %s live_error=%s",
                "using the catalog only" if catalog else "no catalog to fall back on",
                type(exc).__name__,
            )
            outcome = LiveOutcome(failed=True)
            chosen = entry = None
        fallback = fallback_reason(
            True, outcome, sum(r.track.duration_sec for r in outcome.fitted) if entry else 0,
            1, live,
        )

    if entry is None and result.entries:
        chosen = await _from_catalog(
            result.entries, pool, fitter(), tempo_weight, rng, adapters, client, settings, started
        )
        if chosen is not None:
            entry = _entry(
                chosen, intent, result, feature_index, previous_tempo, previous_estimated
            )

    if entry is None and pool.restricted:
        # Nothing in the pool fits: the `out` tier, live first, then the dataset.
        out_fitter = fitter()
        chosen = next((item for item in outcome.reserve if out_fitter.take(item.track)), None)
        if chosen is None and result.reserve:
            chosen = await _from_catalog(
                result.reserve,
                pool,
                fitter(),
                tempo_weight,
                rng,
                adapters,
                client,
                settings,
                started,
            )
        if chosen is not None:
            try:
                entry = _entry(
                    chosen, intent, result, feature_index, previous_tempo, previous_estimated
                )
            except Exception as exc:  # noqa: BLE001 - live must never fail the request
                if chosen.candidate.origin is not Origin.LIVE:
                    raise
                logger.warning(
                    "side b replace: live failed, using the catalog only live_error=%s",
                    type(exc).__name__,
                )
                chosen = entry = None

    hits, requests = provider_counts(live if use_live else None)
    return _respond(
        intent, replace_index, budget, result, entry, fallback, hits, requests, pool, catalog
    )


async def _from_catalog(
    candidates: Sequence[SideBCandidate],
    pool: LanguagePool,
    fitter: _Fitter,
    tempo_weight: Callable[[float], float],
    rng: random.Random,
    adapters: Sequence[SourceAdapter],
    client: httpx.AsyncClient,
    settings: Settings,
    started: float,
) -> Resolved | None:
    """The first allowed dataset candidate that resolves and fits, or None.

    Candidates are put in a weighted random order (the engine score and the
    neighbour tempo), and the first `CATALOG_RESOLVED` are resolved at once.
    With a restricted pool the order keeps the language tiers: the weighted
    order inside the `in` tier, then inside `unknown`, then inside `out`.
    """
    entries: list[SideBCandidate] = list(candidates)
    weights = sampling_weights([c.score for c in entries])
    weights = [w * tempo_weight(c.row.tempo) for w, c in zip(weights, entries, strict=True)]
    order = weighted_order(weights, [c.row.dataset_id for c in entries], rng)
    if pool.restricted:
        ranks = {tier: rank for rank, tier in enumerate(TIER_ORDER)}
        order.sort(key=lambda i: ranks[pool.tier(entries[i].language)])  # stable
    ordered = [entries[i] for i in order][:CATALOG_RESOLVED]
    remaining = settings.side_b_resolve_deadline_sec - (time.monotonic() - started)
    resolved, _ = await resolve_candidates(
        ordered,
        adapters,
        client,
        settings.source_timeout_sec,
        max(_MIN_CATALOG_SEC, remaining),
    )
    for item in resolved:
        if fitter.take(item.track):
            return item
    return None

