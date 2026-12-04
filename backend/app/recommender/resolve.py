"""Side B assembly: live tracks first, the mood dataset as the fallback.

Without a dataset (`catalog_available` is False: unset path, missing file or
failed load) Side B runs live-only. The engine still builds the Side A profile
(the cascade without the dataset tiers, `default` being `STATIC_PRIOR`), the
live path is unchanged, and there is no catalog fallback: whatever live fits is
returned, or an empty list with a `reason`. See `build_side_b_with_telemetry`.

Implements design.md "Side B Engine > Resolution and fitting" and "Live
discovery". The module has no HTTP layer: the router passes in the adapters,
the live provider, the shared client and the indexes.

Order of work, under one overall deadline (`side_b_resolve_deadline_sec`):

1. The engine scores dataset candidates and builds the Side A profile.
2. Live: the pool (external catalogs) is built within `LIVE_DEADLINE_SHARE` of
   the deadline, scored like dataset rows, sampled at random and fitted by
   duration.
3. If live tracks cover less than `side_b_live_min_fill` of the side, or live is
   off or failed, the dataset candidates are resolved to playable tracks in the
   time that is left and fitted into the remaining seconds, under the same
   exclusions and artist caps.
4. BPM smoothing orders everything, and notes are built on that final order.

Language pool: with a restricted pool the fill order is live `in`, live
`unknown`, the dataset's `in` and `unknown`, and only if the side is still below
`side_b_live_min_fill`, the `out` tier (live first, then the dataset), stopping as
soon as the minimum is reached. See `app.recommender.language`.

Any exception in the live path falls back to the dataset only. Only counts are
logged. Never log URLs, titles, queries or credentials.
"""

import asyncio
import logging
import math
import random
import secrets
import time
from collections import Counter
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace

import httpx

from app.aggregator import aggregate
from app.aggregator.base import SourceAdapter
from app.aggregator.deadline import wait_until_deadline
from app.aggregator.dedup import dedup_key
from app.config import Settings
from app.dataset import FeatureIndex, enrich_tracks
from app.models.side_b import (
    EstimatedBy,
    LanguageMix,
    ProfileMatch,
    RecommendSideBResponse,
    SideBEntry,
    SourceMix,
)
from app.models.track import Track
from app.recommender.discovery import (
    KIND_ERROR,
    KIND_RATE_LIMITED,
    KIND_TIMEOUT,
    DiscoveryProvider,
)
from app.recommender.engine import (
    NO_DATASET_INDEX,
    catalog_available,
    per_artist_cap,
    recommend_side_b,
)
from app.recommender.explain import explain_catalog, explain_live
from app.recommender.genres import Bucket, GenreProfile
from app.recommender.index import VectorIndex, artist_key
from app.recommender.language import (
    ANY_LANGUAGE,
    LanguagePool,
    LanguageTier,
    count_tiers,
)
from app.recommender.live_pool import LivePick, build_pool
from app.recommender.live_select import select_live
from app.recommender.models import (
    FallbackReason,
    Intent,
    Origin,
    SideBCandidate,
    SideBReason,
    SideBResult,
    SideBTelemetry,
)
from app.recommender.smoothing import smooth_bpm

logger = logging.getLogger(__name__)

REASON_NO_CANDIDATES = SideBReason.NO_CANDIDATES
REASON_NO_PLAYABLE_MATCHES = SideBReason.NO_PLAYABLE_MATCHES

# The share of `side_b_resolve_deadline_sec` the live path may use. The rest is
# kept for the dataset fallback, which needs time to resolve candidates. If the
# live path finishes early, the fallback gets the time that is left, not just
# the reserve.
LIVE_DEADLINE_SHARE = 0.7
# Least time the dataset fallback is given, even when live ran out the clock.
_MIN_CATALOG_SEC = 0.5

MAX_CANDIDATES = 60
# Average track length used to size the candidate pool, and the over-fetch
# factor that leaves room for unresolved and non-fitting candidates.
_AVG_TRACK_SEC = 210
_OVERFETCH = 3
MAX_CONCURRENT_RESOLUTIONS = 5
_RESOLVE_LIMIT = 5


def candidate_count(max_side_sec: int) -> int:
    """How many candidates to request from the engine."""
    return min(MAX_CANDIDATES, math.ceil(max_side_sec / _AVG_TRACK_SEC) * _OVERFETCH)


def _usable(key: tuple[str, str]) -> bool:
    return bool(key[0]) and bool(key[1])


@dataclass(frozen=True)
class Resolved:
    candidate: SideBCandidate
    track: Track


async def _resolve_one(
    candidate: SideBCandidate,
    semaphore: asyncio.Semaphore,
    adapters: Sequence[SourceAdapter],
    client: httpx.AsyncClient,
    timeout: float,
) -> Track | None:
    """The playable track whose `dedup_key` equals the candidate's, or None.

    The aggregator keeps one result per key and prefers the higher-priority
    source, so the first exact match is the best one. Near misses are never
    accepted. Any failure yields None.
    """
    row = candidate.row
    wanted = dedup_key(row.artist, row.title)
    if not _usable(wanted):
        return None
    try:
        async with semaphore:
            found = await aggregate(
                adapters,
                client,
                f"{row.artist} {row.title}",
                limit=_RESOLVE_LIMIT,
                timeout=timeout,
            )
    except Exception as exc:  # noqa: BLE001 - one candidate must not fail the request
        logger.info("side b: candidate skipped (%s)", type(exc).__name__)
        return None
    for track in found:
        if dedup_key(track.artist, track.title) == wanted:
            return track
    return None


async def resolve_candidates(
    candidates: Sequence[SideBCandidate],
    adapters: Sequence[SourceAdapter],
    client: httpx.AsyncClient,
    timeout: float,
    deadline: float,
) -> tuple[list[Resolved], int]:
    """Resolve candidates concurrently (at most 5 at once) within `deadline`.

    Returns the resolved pairs in candidate order, and how many resolutions
    were still pending at the deadline (they are cancelled). Never raises
    because of the deadline.
    """
    semaphore = asyncio.Semaphore(MAX_CONCURRENT_RESOLUTIONS)
    tasks = [
        asyncio.create_task(_resolve_one(c, semaphore, adapters, client, timeout))
        for c in candidates
    ]
    pending = await wait_until_deadline(tasks, deadline)

    resolved: list[Resolved] = []
    for candidate, task in zip(candidates, tasks, strict=True):
        if task.cancelled() or task.exception() is not None:
            continue
        track = task.result()
        if track is not None:
            resolved.append(Resolved(candidate, track))
    return resolved, pending


def fit_tracks(
    resolved: Sequence[Resolved],
    side_a: Sequence[Track],
    max_side_sec: int,
    per_artist: int | None = None,
    exclude_ids: Collection[str] = (),
) -> list[Resolved]:
    """Pick resolved tracks in the given (score) order until the side is full.

    A track that does not fit is skipped and the scan goes on. Tracks that
    match Side A, or a track already picked, by `track_id` or `dedup_key` are
    dropped, and so are `exclude_ids`. With `per_artist`, an artist never gets
    more than that many tracks. An exact fit is allowed.
    """
    fitter = _Fitter(side_a, max_side_sec, per_artist, exclude_ids)
    picked: list[Resolved] = []
    for item in resolved:
        if fitter.take(item.track):
            picked.append(item)
    return picked


class _Fitter:
    """Running state of fitting: what is taken, the time used, the artist counts.

    `exclude_ids` and `exclude_keys` are tracks that must never be taken (and
    `side_a` always is). `taken` seeds the artist counts with tracks already on
    the side that this fitter does not place itself.
    """

    def __init__(
        self,
        side_a: Sequence[Track],
        max_side_sec: int,
        per_artist: int | None = None,
        exclude_ids: Collection[str] = (),
        exclude_keys: Collection[tuple[str, str]] = (),
        taken: Mapping[str, int] | None = None,
    ) -> None:
        self._max = max_side_sec
        self._per_artist = per_artist
        self._ids = {t.track_id for t in side_a} | set(exclude_ids)
        self._keys = {
            key for t in side_a if _usable(key := dedup_key(t.artist, t.title))
        } | set(exclude_keys)
        self._artists: Counter[str] = Counter(taken or {})
        self._total = 0

    @property
    def total(self) -> int:
        """Seconds taken so far."""
        return self._total

    def take(self, track: Track) -> bool:
        """Take `track` if it is new, allowed and fits. Return whether it was taken."""
        key = dedup_key(track.artist, track.title)
        if track.track_id in self._ids or (_usable(key) and key in self._keys):
            return False
        if self._total + track.duration_sec > self._max:
            return False
        artist = artist_key(track.artist)
        if self._per_artist is not None and self._artists[artist] >= self._per_artist:
            return False
        self._ids.add(track.track_id)
        if _usable(key):
            self._keys.add(key)
        self._artists[artist] += 1
        self._total += track.duration_sec
        return True


def _effective(item: Resolved) -> SideBCandidate:
    """The candidate with the resolved track's tempo when it has one.

    Smoothing and notes then agree with the track on the tape. Without
    `audio_features` the candidate row's tempo stays.
    """
    features = item.track.audio_features
    if features is None or features.tempo == item.candidate.row.tempo:
        return item.candidate
    row = item.candidate.row.model_copy(update={"tempo": features.tempo})
    return replace(item.candidate, row=row)


_LOGGED_GENRES = 3


def _format_genres(profile: GenreProfile) -> str:
    """`metal:0.67,rock:0.33` (top 3, rounded), or `none` without genres."""
    top = profile.top(_LOGGED_GENRES)
    return ",".join(f"{genre}:{weight:.2f}" for genre, weight in top) or "none"


def _bucket_counts(fitted: Sequence[SideBCandidate]) -> dict[Bucket, int]:
    counts = dict.fromkeys(Bucket, 0)
    for candidate in fitted:
        if candidate.match is not None and candidate.match.bucket is not None:
            counts[candidate.match.bucket] += 1
    return counts


def _format_quota(fitted: Sequence[SideBCandidate]) -> str:
    """`metal:4,pop:4`: fitted `same` picks by assigned Side A genre, or `none`."""
    picks = Counter(
        c.match.genre
        for c in fitted
        if c.match is not None and c.match.bucket is Bucket.SAME and c.match.genre
    )
    ordered = sorted(picks.items(), key=lambda item: (-item[1], item[0]))
    return ",".join(f"{genre}:{count}" for genre, count in ordered) or "none"


@dataclass(frozen=True)
class LiveStats:
    """What live discovery did for one request. Counts only, for the INFO line.

    `pool` is the filtered pool size. `live_fitted` and `catalog_fitted` count
    the tracks of each origin that made it onto the side. `cache_hits` and
    `live_requests` come from the provider: lookups served without a request,
    and real requests made.
    """

    enabled: bool = False
    pool: int = 0
    live_fitted: int = 0
    catalog_fitted: int = 0
    fallback: FallbackReason = FallbackReason.LIVE_DISABLED
    cache_hits: int = 0
    live_requests: int = 0


def provider_counts(provider: DiscoveryProvider | None) -> tuple[int, int]:
    """(cache hits, real requests) of a provider, 0 for none."""
    if provider is None:
        return 0, 0
    return provider.cache_hits, provider.requests_made


def _respond(
    intent: Intent,
    side_a_count: int,
    result: SideBResult,
    entries: list[SideBEntry],
    reason: SideBReason | None,
    fitted_candidates: Sequence[SideBCandidate] = (),
    stats: LiveStats = LiveStats(),
    languages: LanguagePool = ANY_LANGUAGE,
    catalog: bool = True,
) -> tuple[RecommendSideBResponse, SideBTelemetry]:
    """The response and its telemetry values, plus the one INFO line per request.

    Counts and genre names only. The bucket counts are those of the fitted
    dataset tracks: `same`, `related` and `other` stay 0 for Plot Twist, for
    live-only sides and when the Side A has no genres. `quota` lists the
    fitted `same` picks per assigned Side A genre. `fitted` counts every track
    on the side, live ones included. `languages` are the requested codes (or
    `any`) and `lang_*` the tracks per language tier: codes, never titles.
    `catalog` says whether the dataset was available (`catalog=available` or
    `unavailable` in the line).
    """
    counts = result.counts
    buckets = _bucket_counts(fitted_candidates)
    mix = count_tiers((e.language for e in entries), languages)
    logger.info(
        "side b: intent=%s side_a=%d exact=%d estimated=%d "
        "(artist=%d genre=%d default=%d) ignored=%d reason=%s fitted=%d "
        "genres=%s same=%d related=%d other=%d quota=%s "
        "live=%s pool=%d live_fitted=%d catalog_fitted=%d fallback=%s "
        "cache_hits=%d live_requests=%d catalog=%s "
        "languages=%s lang_in=%d lang_unknown=%d lang_out=%d",
        intent.value,
        side_a_count,
        counts.exact,
        counts.estimated,
        counts.artist,
        counts.genre,
        counts.default,
        counts.ignored,
        reason.value if reason is not None else "none",
        len(entries),
        _format_genres(result.genre_profile),
        buckets[Bucket.SAME],
        buckets[Bucket.RELATED],
        buckets[Bucket.OTHER],
        _format_quota(fitted_candidates),
        "enabled" if stats.enabled else "disabled",
        stats.pool,
        stats.live_fitted,
        stats.catalog_fitted,
        stats.fallback.value,
        stats.cache_hits,
        stats.live_requests,
        catalog_label(catalog),
        languages.label(),
        mix.in_pool,
        mix.unknown,
        mix.out_of_pool,
    )
    response = RecommendSideBResponse(
        side_b_tracks=entries,
        reason=reason,
        profile_match=profile_match(result),
        source_mix=source_mix(entries),
        fallback_reason=stats.fallback,
        language_mix=LanguageMix(
            in_pool=mix.in_pool, unknown=mix.unknown, out_of_pool=mix.out_of_pool
        ),
        language_fallback=languages.restricted and mix.out_of_pool > 0,
    )
    telemetry = SideBTelemetry(
        intent=intent,
        languages=languages.label(),
        genres=tuple(result.genre_profile.top(3)),
        profile=dict(result.profile) if result.profile is not None else None,
        catalog=catalog,
    )
    return response, telemetry


def catalog_label(catalog: bool) -> str:
    """The `catalog=` log value: `available` when the dataset can be searched."""
    return "available" if catalog else "unavailable"


def profile_match(result: SideBResult) -> ProfileMatch:
    counts = result.counts
    return ProfileMatch(
        exact=counts.exact,
        estimated=counts.estimated,
        ignored=counts.ignored,
        estimated_by=EstimatedBy(
            artist=counts.artist, genre=counts.genre, default=counts.default
        ),
    )


def source_mix(entries: Sequence[SideBEntry]) -> SourceMix:
    live = sum(1 for e in entries if e.origin is Origin.LIVE)
    return SourceMix(live=live, catalog=len(entries) - live)


def _entry_notes(
    ordered: Sequence[SideBCandidate],
    intent: Intent,
    profile: dict[str, float],
    previous_tempo: float | None,
    previous_estimated: bool,
) -> list[str]:
    """The note of each candidate, in the order given.

    `previous_tempo` is the tempo before the first one (None: no transition
    suffix for it), and `previous_estimated` whether that tempo is an estimate.
    A transition is estimated when either of its tempos is.
    """
    notes: list[str] = []
    for candidate in ordered:
        estimated = previous_estimated or candidate.tempo_estimated
        if candidate.live is not None:
            notes.append(explain_live(candidate.live, candidate.row, previous_tempo, estimated))
        else:
            notes.append(
                explain_catalog(
                    intent,
                    candidate.row,
                    profile,
                    previous_tempo,
                    candidate.match,
                    estimated,
                )
            )
        previous_tempo = candidate.row.tempo
        previous_estimated = candidate.tempo_estimated
    return notes


def _compose(
    intent: Intent,
    result: SideBResult,
    placed: Sequence[Resolved],
    feature_index: FeatureIndex,
) -> tuple[list[SideBEntry], list[SideBCandidate]]:
    """The ordered entries (with notes) for the fitted tracks.

    `placed` mixes live and dataset picks. Also returns the dataset candidates
    that made it onto the side. Nothing fitted gives empty lists. The order and
    the notes depend only on what is fitted, so the catalog-only fallback is
    the same as live switched off.
    """
    if not placed:
        return [], []
    enriched = enrich_tracks([item.track for item in placed], feature_index)
    picks: list[Resolved] = []
    for item, track in zip(placed, enriched, strict=True):
        # A dataset candidate takes the tempo of its resolved track when it has
        # one. A live pick's tempo already comes from the same cascade.
        candidate = (
            _effective(item) if item.candidate.origin is Origin.CATALOG else item.candidate
        )
        picks.append(Resolved(candidate, track))
    # `last_tempo` and `profile` are set whenever the engine has no reason.
    assert result.last_tempo is not None and result.profile is not None
    track_by_row = {p.candidate.row.dataset_id: p.track for p in picks}
    ordered = smooth_bpm([p.candidate for p in picks], result.last_tempo)
    notes = _entry_notes(ordered, intent, result.profile, None, False)
    entries = [
        SideBEntry(
            track=track_by_row[candidate.row.dataset_id],
            explainability_note=note,
            origin=candidate.origin,
            language=candidate.language,
        )
        for candidate, note in zip(ordered, notes, strict=True)
    ]
    catalog = [p.candidate for p in picks if p.candidate.origin is Origin.CATALOG]
    return entries, catalog


@dataclass(frozen=True)
class LiveOutcome:
    """What the live path produced.

    `fitted` are the live picks that fit, in sampled order. `reserve` are the
    picks of the `out` language tier, not fitted: they are only used when the
    side stays below the minimum fill. `timed_out` says the live deadline cut
    the pool short, `failed` that the live path raised.
    """

    fitted: tuple[Resolved, ...] = ()
    pool: int = 0
    timed_out: bool = False
    failed: bool = False
    reserve: tuple[Resolved, ...] = ()


async def run_live(
    intent: Intent,
    side_a: Sequence[Track],
    provider: DiscoveryProvider,
    rng: random.Random,
    result: SideBResult,
    vector_index: VectorIndex,
    feature_index: FeatureIndex | None,
    settings: Settings,
    fitter: "_Fitter",
    limit: int,
    blocked_ids: Collection[str],
    blocked_keys: Collection[tuple[str, str]],
    *,
    genre_profile: GenreProfile | None = None,
    factor: Callable[[LivePick], float] | None = None,
    max_picks: int | None = None,
    languages: LanguagePool = ANY_LANGUAGE,
) -> LiveOutcome:
    """Build, score, sample and fit the live pool within the live deadline.

    `blocked_ids` and `blocked_keys` (Side A, exclusions) never get through.
    `genre_profile` replaces the Side A one for the quotas (an empty one turns
    them off), `factor` multiplies each pick's sampling weight, and `max_picks`
    stops fitting after that many picks. A restricted `languages` pool biases the
    pool and fits the `in` then `unknown` tiers only: the `out` picks come back
    in `LiveOutcome.reserve`. Exceptions propagate: the caller owns the guard
    that falls back to the dataset. A pool that is late is cancelled and counted
    as `timed_out`.
    """
    assert result.profile is not None and result.query_vector is not None
    profile = result.genre_profile if genre_profile is None else genre_profile
    task = asyncio.create_task(
        build_pool(
            intent,
            side_a,
            provider,
            rng,
            vector_index=vector_index,
            feature_index=feature_index,
            profile=result.profile,
            genre_profile=result.genre_profile,
            artist_sample=settings.side_b_live_artist_sample,
            languages=languages,
        )
    )
    pending = await wait_until_deadline(
        [task], settings.side_b_resolve_deadline_sec * LIVE_DEADLINE_SHARE
    )
    if task.cancelled():
        return LiveOutcome(timed_out=pending > 0)
    pool = task.result()  # re-raises what the pool raised
    ordered = select_live(
        pool.picks,
        intent,
        query_vector=result.query_vector,
        default_danceability=vector_index.default_danceability,
        genre_profile=profile,
        limit=limit,
        rng=rng,
        blocked_ids=blocked_ids,
        blocked_keys=blocked_keys,
        factor=factor,
        languages=languages,
    )
    fitted: list[Resolved] = []
    reserve: list[Resolved] = []
    for pick in ordered:
        if max_picks is not None and len(fitted) >= max_picks:
            break
        if languages.tier(pick.candidate.language) is LanguageTier.OUT:
            reserve.append(Resolved(pick.candidate, pick.track))
        elif fitter.take(pick.track):
            fitted.append(Resolved(pick.candidate, pick.track))
    return LiveOutcome(tuple(fitted), pool=len(pool), reserve=tuple(reserve))


def fallback_reason(
    use_live: bool,
    outcome: LiveOutcome,
    live_seconds: int,
    threshold: float,
    provider: DiscoveryProvider | None,
) -> FallbackReason:
    """Why the dataset fills in (or `none` when live filled the side).

    * Live off or without a provider: `live_disabled`.
    * The live path raised: `live_error`.
    * Live tracks reach `threshold` seconds: `none`.
    * No live track at all: the failures the provider saw decide, rate limits
      first, then timeouts (the live deadline counts), then other errors.
    * Otherwise live gave some but not enough: `too_few_live`.
    """
    if not use_live:
        return FallbackReason.LIVE_DISABLED
    if outcome.failed:
        return FallbackReason.LIVE_ERROR
    if live_seconds >= threshold:
        return FallbackReason.NONE
    if not outcome.fitted:
        failures = provider.failures if provider is not None else Counter()
        if failures[KIND_RATE_LIMITED]:
            return FallbackReason.LIVE_RATE_LIMITED
        if outcome.timed_out or failures[KIND_TIMEOUT]:
            return FallbackReason.LIVE_TIMEOUT
        if failures[KIND_ERROR]:
            return FallbackReason.LIVE_ERROR
    return FallbackReason.TOO_FEW_LIVE


_LIVE_FAILURES = frozenset(
    {FallbackReason.LIVE_TIMEOUT, FallbackReason.LIVE_RATE_LIMITED, FallbackReason.LIVE_ERROR}
)


def empty_reason(
    catalog: bool, result: SideBResult, outcome: LiveOutcome, fallback: FallbackReason
) -> SideBReason:
    """Why nothing made it onto the side.

    With a dataset: `no_playable_matches` when the engine had candidates (dataset
    ones that did not resolve or fit), else `no_candidates`.

    Live-only: the candidates are the live pool. `no_playable_matches` when live
    ran and failed (timeout, rate limit, error) or its picks did not fit,
    `no_candidates` when the pool was empty and nothing failed, or live is off.
    """
    if catalog:
        has_candidates = bool(result.entries or result.reserve)
    else:
        has_candidates = (
            outcome.pool > 0 or bool(outcome.reserve) or fallback in _LIVE_FAILURES
        )
    return REASON_NO_PLAYABLE_MATCHES if has_candidates else REASON_NO_CANDIDATES


async def build_side_b_with_telemetry(
    side_a: Sequence[Track],
    intent: Intent,
    max_side_sec: int,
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
) -> tuple[RecommendSideBResponse, SideBTelemetry]:
    """Generate Side B for `side_a`, with the values telemetry reports.

    Returns `(response, telemetry)`. `build_side_b` is this without the second
    item. Never raises for missing data or sources.

    With a `live` provider and `side_b_live_enabled`, live tracks are the
    primary source: the pool is built, scored, sampled at random and fitted
    within `LIVE_DEADLINE_SHARE` of the overall deadline. The mood dataset
    fills the rest when live covers less than `side_b_live_min_fill` of
    `max_side_sec`, and everything when live is off, late, rate limited, empty
    or raises. A failure in the live path, or in building a live note, falls
    back to the dataset-only side and logs one WARNING with the error class
    (`live_error=<Class>`). `exclude_track_ids` never appear in the result.
    `rng` drives every random choice; production leaves it None for a fresh
    `secrets`-seeded one per request.

    Without a dataset (`vector_index` None or empty) Side B is live-only: the
    Side A profile comes from the cascade without the dataset tiers, the live
    path is the same, and there is no catalog fallback. Whatever live fits is
    returned. An empty result has `reason` `no_candidates` when the live pool
    was empty and nothing failed (or live is off), and `no_playable_matches`
    when live failed or its picks did not fit. `fallback_reason` stays truthful
    about live, `source_mix.catalog` is 0 and the INFO line says
    `catalog=unavailable`.

    `languages` restricts Side B to a pool of languages (empty: any). The fill
    prefers the `in` tier, then `unknown`, live before dataset, and only takes
    `out` tracks while the side is below `side_b_live_min_fill`. The response
    says how the tracks split (`language_mix`) and whether `out` was needed.
    """
    started = time.monotonic()
    intent = Intent(intent)
    language_pool = LanguagePool.of(languages)
    wanted = candidate_count(max_side_sec)
    use_live = live is not None and settings.side_b_live_enabled
    exclude_ids = frozenset(exclude_track_ids)
    catalog = catalog_available(vector_index)
    # Without a dataset the index is the empty one and no feature index is used
    # for the profile: the cascade skips its dataset tiers.
    index = vector_index if catalog and vector_index is not None else NO_DATASET_INDEX
    profile_features = feature_index if catalog else None
    # FAISS search is CPU-bound: keep it off the event loop.
    result = await asyncio.to_thread(
        recommend_side_b,
        side_a,
        intent,
        vector_index,
        feature_index,
        wanted,
        False,
        language_pool,
    )
    if result.reason is not None:
        # No profile: there is nothing to score live tracks with.
        return _respond(
            intent,
            len(side_a),
            result,
            [],
            result.reason,
            stats=LiveStats(
                enabled=use_live,
                fallback=FallbackReason.NONE if use_live else FallbackReason.LIVE_DISABLED,
            ),
            languages=language_pool,
            catalog=catalog,
        )

    rng = rng if rng is not None else random.Random(secrets.randbits(64))
    cap = per_artist_cap(intent)

    def new_fitter() -> _Fitter:
        return _Fitter(side_a, max_side_sec, cap, exclude_ids)

    fitter = new_fitter()
    outcome = LiveOutcome()
    if use_live:
        assert live is not None
        try:
            outcome = await run_live(
                intent,
                side_a,
                live,
                rng,
                result,
                index,
                profile_features,
                settings,
                fitter,
                wanted,
                exclude_ids | {t.track_id for t in side_a},
                {key for t in side_a if _usable(key := dedup_key(t.artist, t.title))},
                languages=language_pool,
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - live must never fail Side B
            # Only the class: messages may carry titles or URLs.
            logger.warning(
                "side b: live failed, %s live_error=%s",
                "using the catalog only" if catalog else "no catalog to fall back on",
                type(exc).__name__,
            )
            outcome = LiveOutcome(failed=True)
            fitter = new_fitter()
    live_fitted = list(outcome.fitted)
    live_seconds = sum(item.track.duration_sec for item in live_fitted)
    threshold = settings.side_b_live_min_fill * max_side_sec
    fallback = fallback_reason(use_live, outcome, live_seconds, threshold, live)

    resolved: list[Resolved] | None = None
    timed_out = 0

    async def fill_from_catalog(into: _Fitter) -> list[Resolved]:
        """Resolve the dataset candidates (once) and fit them into `into`."""
        nonlocal resolved, timed_out
        if resolved is None:
            remaining = settings.side_b_resolve_deadline_sec - (time.monotonic() - started)
            resolved, timed_out = await resolve_candidates(
                result.entries,
                adapters,
                client,
                settings.source_timeout_sec,
                max(_MIN_CATALOG_SEC, remaining),
            )
        return [item for item in resolved if into.take(item.track)]

    async def fill_out_of_pool(
        into: _Fitter, live_reserve: Sequence[Resolved]
    ) -> tuple[list[Resolved], list[Resolved]]:
        """The `out` tier tracks (live, then dataset) that lift the side to the minimum fill.

        Nothing is taken unless the pool is restricted and the side is still
        below `threshold` seconds, and it stops as soon as it is reached.
        """
        live_out: list[Resolved] = []
        catalog_out: list[Resolved] = []
        if not language_pool.restricted or into.total >= threshold:
            return live_out, catalog_out
        for item in live_reserve:
            if into.total >= threshold:
                break
            if into.take(item.track):
                live_out.append(item)
        if into.total < threshold and result.reserve:
            remaining = settings.side_b_resolve_deadline_sec - (time.monotonic() - started)
            reserved, _ = await resolve_candidates(
                result.reserve,
                adapters,
                client,
                settings.source_timeout_sec,
                max(_MIN_CATALOG_SEC, remaining),
            )
            for item in reserved:
                if into.total >= threshold:
                    break
                if into.take(item.track):
                    catalog_out.append(item)
        return live_out, catalog_out

    catalog_fitted: list[Resolved] = []
    if catalog and (live_seconds < threshold or not use_live):
        catalog_fitted = await fill_from_catalog(fitter)
    live_out, catalog_out = await fill_out_of_pool(fitter, outcome.reserve)

    try:
        entries, fitted_candidates = _compose(
            intent,
            result,
            [*live_fitted, *live_out, *catalog_fitted, *catalog_out],
            feature_index,
        )
    except Exception as exc:  # noqa: BLE001 - live must never fail Side B
        if not live_fitted and not live_out:
            raise
        logger.warning(
            "side b: live failed, %s live_error=%s",
            "using the catalog only" if catalog else "no catalog to fall back on",
            type(exc).__name__,
        )
        live_fitted = []
        live_out = []
        fallback = FallbackReason.LIVE_ERROR
        if catalog:
            retry = new_fitter()
            catalog_fitted = await fill_from_catalog(retry)
            _, catalog_out = await fill_out_of_pool(retry, ())
            entries, fitted_candidates = _compose(
                intent, result, [*catalog_fitted, *catalog_out], feature_index
            )
        else:
            # Live-only: there is no catalog to fall back on.
            entries, fitted_candidates = [], []

    if resolved is not None:
        logger.info(
            "side b: candidates=%d resolved=%d fitted=%d timed_out=%d",
            len(result.entries),
            len(resolved),
            len(catalog_fitted),
            timed_out,
        )
    hits, requests = provider_counts(live if use_live else None)
    stats = LiveStats(
        enabled=use_live,
        pool=outcome.pool,
        live_fitted=len(live_fitted) + len(live_out),
        catalog_fitted=len(catalog_fitted) + len(catalog_out),
        fallback=fallback,
        cache_hits=hits,
        live_requests=requests,
    )
    if not entries:
        reason = empty_reason(catalog, result, outcome, fallback)
        return _respond(
            intent,
            len(side_a),
            result,
            [],
            reason,
            stats=stats,
            languages=language_pool,
            catalog=catalog,
        )
    return _respond(
        intent, len(side_a), result, entries, None, fitted_candidates, stats, language_pool, catalog
    )


async def build_side_b(
    side_a: Sequence[Track],
    intent: Intent,
    max_side_sec: int,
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
) -> RecommendSideBResponse:
    """Generate Side B for `side_a`. See `build_side_b_with_telemetry`."""
    response, _ = await build_side_b_with_telemetry(
        side_a,
        intent,
        max_side_sec,
        vector_index=vector_index,
        feature_index=feature_index,
        adapters=adapters,
        client=client,
        settings=settings,
        live=live,
        rng=rng,
        exclude_track_ids=exclude_track_ids,
        languages=languages,
    )
    return response
