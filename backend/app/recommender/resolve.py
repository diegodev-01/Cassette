"""Side B assembly: engine candidates -> playable tracks that fit the side.

Implements design.md "Side B Engine > Resolution and fitting". The module has
no HTTP layer: the router passes in the adapters, the shared client and the
indexes.

Only counts are logged. Never log URLs, queries or credentials.
"""

import asyncio
import logging
import math
import random
import secrets
from collections import Counter
from collections.abc import Sequence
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
    ProfileMatch,
    RecommendSideBResponse,
    SideBEntry,
)
from app.models.track import Track
from app.recommender.discovery import DiscoveryProvider
from app.recommender.discovery_pool import (
    DiscoveryPick,
    DiscoveryPool,
    build_pool,
    pick_count,
    select_picks,
)
from app.recommender.engine import per_artist_cap, recommend_side_b
from app.recommender.explain import explain, explain_discovery
from app.recommender.genres import Bucket, GenreProfile
from app.recommender.index import VectorIndex, artist_key
from app.recommender.models import Intent, SideBCandidate, SideBReason, SideBResult
from app.recommender.smoothing import smooth_bpm

logger = logging.getLogger(__name__)

REASON_NO_CANDIDATES = SideBReason.NO_CANDIDATES
REASON_NO_PLAYABLE_MATCHES = SideBReason.NO_PLAYABLE_MATCHES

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
    resolved: Sequence[Resolved], side_a: Sequence[Track], max_side_sec: int
) -> list[Resolved]:
    """Pick resolved tracks in the given (score) order until the side is full.

    A track that does not fit is skipped and the scan goes on. Tracks that
    match Side A, or a track already picked, by `track_id` or `dedup_key` are
    dropped. An exact fit is allowed.
    """
    fitter = _Fitter(side_a, max_side_sec)
    picked: list[Resolved] = []
    for item in resolved:
        if fitter.take(item.track):
            picked.append(item)
    return picked


def fit_blend(
    discovery: Sequence[DiscoveryPick],
    resolved: Sequence[Resolved],
    side_a: Sequence[Track],
    max_side_sec: int,
    per_artist: int,
) -> tuple[list[DiscoveryPick], list[Resolved]]:
    """Fit the side with discovery picks reserved first.

    1. The discovery picks, in the order given. One that does not fit is
       skipped.
    2. The dataset candidates in their own order, into the remaining time.

    The fitting rules of `fit_tracks` apply across both groups: no Side A
    track, no track twice (by `track_id` or `dedup_key`), an exact fit is
    allowed. A dataset candidate is also skipped when its artist already holds
    `per_artist` slots and has a discovery pick, so a discovery pick never
    pushes an artist over the per-artist cap. Dataset candidates by other
    artists are unaffected.
    """
    fitter = _Fitter(side_a, max_side_sec)
    taken: Counter[str] = Counter()
    fitted_discovery: list[DiscoveryPick] = []
    for pick in discovery:
        if fitter.take(pick.track):
            taken[artist_key(pick.track.artist)] += 1
            fitted_discovery.append(pick)
    with_discovery = set(taken)
    fitted: list[Resolved] = []
    for item in resolved:
        artist = artist_key(item.track.artist)
        if artist in with_discovery and taken[artist] >= per_artist:
            continue
        if fitter.take(item.track):
            taken[artist] += 1
            fitted.append(item)
    return fitted_discovery, fitted


class _Fitter:
    """Running state of fitting: what is taken, and the time used."""

    def __init__(self, side_a: Sequence[Track], max_side_sec: int) -> None:
        self._max = max_side_sec
        self._ids = {t.track_id for t in side_a}
        self._keys = {
            key for t in side_a if _usable(key := dedup_key(t.artist, t.title))
        }
        self._total = 0

    def take(self, track: Track) -> bool:
        """Take `track` if it is new and fits. Return whether it was taken."""
        key = dedup_key(track.artist, track.title)
        if track.track_id in self._ids or (_usable(key) and key in self._keys):
            return False
        if self._total + track.duration_sec > self._max:
            return False
        self._ids.add(track.track_id)
        if _usable(key):
            self._keys.add(key)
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
class DiscoveryStats:
    """What discovery did for one request. Counts only, for the INFO line.

    `pool` is the filtered pool size, `picked` how many picks were drawn (D),
    `fitted` how many of them made it onto the side.
    """

    enabled: bool = False
    pool: int = 0
    picked: int = 0
    fitted: int = 0
    timed_out: bool = False


async def _discover(
    intent: Intent,
    side_a: Sequence[Track],
    provider: DiscoveryProvider,
    rng: random.Random,
    result: SideBResult,
    vector_index: VectorIndex | None,
    feature_index: FeatureIndex,
    settings: Settings,
) -> tuple[DiscoveryPool, bool]:
    """Build the discovery pool within the overall deadline.

    Returns the pool and whether the deadline cut it short. Never raises: a
    pool that is late or failed is empty, and the response goes on without it.
    """
    assert result.profile is not None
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
            artist_sample=settings.side_b_discovery_artist_sample,
        )
    )
    pending = await wait_until_deadline([task], settings.side_b_resolve_deadline_sec)
    if task.cancelled():
        return DiscoveryPool(), pending > 0
    if task.exception() is not None:
        logger.info("side b: discovery failed (%s)", type(task.exception()).__name__)
        return DiscoveryPool(), False
    return task.result(), False


def _respond(
    intent: Intent,
    side_a_count: int,
    result: SideBResult,
    entries: list[SideBEntry],
    reason: SideBReason | None,
    fitted: int,
    fitted_candidates: Sequence[SideBCandidate] = (),
    discovery: DiscoveryStats = DiscoveryStats(),
) -> RecommendSideBResponse:
    """The response, plus the one INFO line per request.

    Counts and genre names only. The bucket counts are those of the fitted
    dataset tracks: `same`, `related` and `other` stay 0 for Plot Twist and
    when the Side A has no genres. `quota` lists the fitted `same` picks per
    assigned Side A genre. `fitted` counts every track on the side, discovery
    picks included, and the `discovery` fields describe discovery alone.
    """
    counts = result.counts
    buckets = _bucket_counts(fitted_candidates)
    logger.info(
        "side b: intent=%s side_a=%d exact=%d estimated=%d "
        "(artist=%d genre=%d default=%d) ignored=%d reason=%s fitted=%d "
        "genres=%s same=%d related=%d other=%d quota=%s "
        "discovery=%s pool=%d picked=%d fitted_discovery=%d discovery_timed_out=%s",
        intent.value,
        side_a_count,
        counts.exact,
        counts.estimated,
        counts.artist,
        counts.genre,
        counts.default,
        counts.ignored,
        reason.value if reason is not None else "none",
        fitted,
        _format_genres(result.genre_profile),
        buckets[Bucket.SAME],
        buckets[Bucket.RELATED],
        buckets[Bucket.OTHER],
        _format_quota(fitted_candidates),
        "enabled" if discovery.enabled else "disabled",
        discovery.pool,
        discovery.picked,
        discovery.fitted,
        "true" if discovery.timed_out else "false",
    )
    return RecommendSideBResponse(
        side_b_tracks=entries,
        reason=reason,
        profile_match=ProfileMatch(
            exact=counts.exact,
            estimated=counts.estimated,
            ignored=counts.ignored,
            estimated_by=EstimatedBy(
                artist=counts.artist, genre=counts.genre, default=counts.default
            ),
        ),
    )


def _compose(
    intent: Intent,
    result: SideBResult,
    fitted: Sequence[Resolved],
    fitted_discovery: Sequence[DiscoveryPick],
    feature_index: FeatureIndex,
) -> tuple[list[SideBEntry], list[SideBCandidate]]:
    """The ordered entries (with notes) for the fitted tracks.

    Also returns the dataset candidates that made it onto the side. Nothing
    fitted gives empty lists. The order and the notes depend only on what is
    fitted, so the catalog-only fallback is the same as discovery switched off.
    """
    if not fitted and not fitted_discovery:
        return [], []
    enriched = enrich_tracks([item.track for item in fitted], feature_index)
    picks = [
        Resolved(_effective(item), track)
        for item, track in zip(fitted, enriched, strict=True)
    ]
    # `last_tempo` and `profile` are set whenever the engine has no reason.
    assert result.last_tempo is not None and result.profile is not None
    track_by_row = {p.candidate.row.dataset_id: p.track for p in picks}
    # Discovery tracks get the same dataset enrichment, whatever the provider did.
    discovery_tracks = enrich_tracks([p.track for p in fitted_discovery], feature_index)
    track_by_row.update(
        {
            p.candidate.row.dataset_id: track
            for p, track in zip(fitted_discovery, discovery_tracks, strict=True)
        }
    )
    ordered = smooth_bpm(
        [p.candidate for p in picks] + [p.candidate for p in fitted_discovery],
        result.last_tempo,
    )

    entries: list[SideBEntry] = []
    previous_tempo: float | None = None
    previous_estimated = False
    for candidate in ordered:
        # A transition is estimated when either of its tempos is.
        estimated = previous_estimated or candidate.tempo_estimated
        if candidate.discovery is not None:
            note = explain_discovery(
                candidate.discovery, candidate.row, previous_tempo, estimated
            )
        else:
            note = explain(
                intent,
                candidate.row,
                result.profile,
                previous_tempo,
                candidate.match,
                estimated,
            )
        entries.append(
            SideBEntry(
                track=track_by_row[candidate.row.dataset_id],
                explainability_note=note,
                origin=candidate.origin,
            )
        )
        previous_tempo = candidate.row.tempo
        previous_estimated = candidate.tempo_estimated
    return entries, [p.candidate for p in picks]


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
    discovery: DiscoveryProvider | None = None,
    rng: random.Random | None = None,
) -> RecommendSideBResponse:
    """Generate Side B for `side_a`. Never raises for missing data or sources.

    With `discovery` (and `side_b_discovery_enabled`), fresh picks found
    through catalog lookups are blended in: discovery runs next to candidate
    resolution under the same deadline, a random subset is reserved first when
    fitting, and the dataset candidates fill the rest. Discovery that fails or
    is late changes nothing, and so does a failure after the pool is built: the
    response falls back to the dataset-only side and logs one WARNING with the
    error class (`discovery_error=<Class>`). A `side_b_discovery_max_share` of 0
    makes no lookups at all. `rng` drives every random choice; production
    leaves it None for a fresh `secrets`-seeded one per request.
    """
    intent = Intent(intent)
    wanted = candidate_count(max_side_sec)
    # A share of 0 means no discovery pick can be added: skip the lookups.
    use_discovery = (
        discovery is not None
        and settings.side_b_discovery_enabled
        and settings.side_b_discovery_max_share > 0
    )
    # FAISS search is CPU-bound: keep it off the event loop.
    result = await asyncio.to_thread(
        recommend_side_b,
        side_a,
        intent,
        vector_index,
        feature_index,
        wanted,
        False,
    )
    if result.reason is not None:
        return _respond(
            intent,
            len(side_a),
            result,
            [],
            result.reason,
            0,
            discovery=DiscoveryStats(enabled=use_discovery),
        )
    if not result.entries:
        # The engine found nothing for this intent (e.g. no row meets the
        # Plot Twist valence contrast). There is nothing to resolve.
        return _respond(
            intent,
            len(side_a),
            result,
            [],
            REASON_NO_CANDIDATES,
            0,
            discovery=DiscoveryStats(enabled=use_discovery),
        )

    rng = rng if rng is not None else random.Random(secrets.randbits(64))
    pool = DiscoveryPool()
    discovery_timed_out = False
    resolution = resolve_candidates(
        result.entries,
        adapters,
        client,
        settings.source_timeout_sec,
        settings.side_b_resolve_deadline_sec,
    )
    if use_discovery:
        assert discovery is not None
        (resolved, timed_out), (pool, discovery_timed_out) = await asyncio.gather(
            resolution,
            _discover(
                intent,
                side_a,
                discovery,
                rng,
                result,
                vector_index,
                feature_index,
                settings,
            ),
        )
    else:
        resolved, timed_out = await resolution

    # What the dataset candidates alone would put on the side. It sizes the
    # discovery share, and it is the fallback when the blend fails.
    catalog_only = fit_tracks(resolved, side_a, max_side_sec)
    drawn: list[DiscoveryPick] = []
    try:
        drawn = select_picks(
            pool,
            pick_count(
                len(catalog_only), settings.side_b_discovery_max_share, len(pool), rng
            ),
            side_a,
            intent,
            rng,
        )
        if drawn:
            fitted_discovery, fitted = fit_blend(
                drawn, resolved, side_a, max_side_sec, per_artist_cap(intent)
            )
        else:
            fitted_discovery, fitted = [], catalog_only
        entries, fitted_candidates = _compose(
            intent, result, fitted, fitted_discovery, feature_index
        )
    except Exception as exc:  # noqa: BLE001 - discovery must never fail Side B
        # Only the class: messages may carry titles or URLs.
        logger.warning(
            "side b: discovery failed, using the catalog only discovery_error=%s",
            type(exc).__name__,
        )
        drawn = []
        fitted_discovery, fitted = [], catalog_only
        entries, fitted_candidates = _compose(
            intent, result, fitted, fitted_discovery, feature_index
        )
    stats = DiscoveryStats(
        enabled=use_discovery,
        pool=len(pool),
        picked=len(drawn),
        fitted=len(fitted_discovery),
        timed_out=discovery_timed_out,
    )
    total_fitted = len(fitted) + len(fitted_discovery)
    logger.info(
        "side b: candidates=%d resolved=%d fitted=%d timed_out=%d",
        len(result.entries),
        len(resolved),
        total_fitted,
        timed_out,
    )
    if not total_fitted:
        return _respond(
            intent, len(side_a), result, [], REASON_NO_PLAYABLE_MATCHES, 0, discovery=stats
        )
    return _respond(
        intent,
        len(side_a),
        result,
        entries,
        None,
        total_fitted,
        fitted_candidates,
        stats,
    )
