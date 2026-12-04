"""Side B assembly: engine candidates -> playable tracks that fit the side.

Implements design.md "Side B Engine > Resolution and fitting". The module has
no HTTP layer: the router passes in the adapters, the shared client and the
indexes.

Only counts are logged. Never log URLs, queries or credentials.
"""

import asyncio
import logging
import math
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
from app.recommender.engine import recommend_side_b
from app.recommender.explain import explain
from app.recommender.genres import Bucket, GenreProfile
from app.recommender.index import VectorIndex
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
    seen_ids = {t.track_id for t in side_a}
    seen_keys = {
        key for t in side_a if _usable(key := dedup_key(t.artist, t.title))
    }
    picked: list[Resolved] = []
    total = 0
    for item in resolved:
        track = item.track
        key = dedup_key(track.artist, track.title)
        if track.track_id in seen_ids or (_usable(key) and key in seen_keys):
            continue
        if total + track.duration_sec > max_side_sec:
            continue
        seen_ids.add(track.track_id)
        if _usable(key):
            seen_keys.add(key)
        picked.append(item)
        total += track.duration_sec
    return picked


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


def _respond(
    intent: Intent,
    side_a_count: int,
    result: SideBResult,
    entries: list[SideBEntry],
    reason: SideBReason | None,
    fitted: int,
    fitted_candidates: Sequence[SideBCandidate] = (),
) -> RecommendSideBResponse:
    """The response, plus the one INFO line per request.

    Counts and genre names only. The bucket counts are those of the fitted
    tracks: `same`, `related` and `other` stay 0 for Plot Twist and when the
    Side A has no genres. `quota` lists the fitted `same` picks per assigned
    Side A genre.
    """
    counts = result.counts
    buckets = _bucket_counts(fitted_candidates)
    logger.info(
        "side b: intent=%s side_a=%d exact=%d estimated=%d "
        "(artist=%d genre=%d default=%d) ignored=%d reason=%s fitted=%d "
        "genres=%s same=%d related=%d other=%d quota=%s",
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
) -> RecommendSideBResponse:
    """Generate Side B for `side_a`. Never raises for missing data or sources."""
    intent = Intent(intent)
    wanted = candidate_count(max_side_sec)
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
        return _respond(intent, len(side_a), result, [], result.reason, 0)
    if not result.entries:
        # The engine found nothing for this intent (e.g. no row meets the
        # Plot Twist valence contrast). There is nothing to resolve.
        return _respond(intent, len(side_a), result, [], REASON_NO_CANDIDATES, 0)

    resolved, timed_out = await resolve_candidates(
        result.entries,
        adapters,
        client,
        settings.source_timeout_sec,
        settings.side_b_resolve_deadline_sec,
    )
    fitted = fit_tracks(resolved, side_a, max_side_sec)
    logger.info(
        "side b: candidates=%d resolved=%d fitted=%d timed_out=%d",
        len(result.entries),
        len(resolved),
        len(fitted),
        timed_out,
    )
    if not fitted:
        return _respond(intent, len(side_a), result, [], REASON_NO_PLAYABLE_MATCHES, 0)

    enriched = enrich_tracks([item.track for item in fitted], feature_index)
    picks = [
        Resolved(_effective(item), track)
        for item, track in zip(fitted, enriched, strict=True)
    ]
    # `last_tempo` and `profile` are set whenever the engine has no reason.
    assert result.last_tempo is not None and result.profile is not None
    track_by_row = {p.candidate.row.dataset_id: p.track for p in picks}
    ordered = smooth_bpm([p.candidate for p in picks], result.last_tempo)

    entries: list[SideBEntry] = []
    previous_tempo: float | None = None
    for candidate in ordered:
        note = explain(
            intent, candidate.row, result.profile, previous_tempo, candidate.match
        )
        entries.append(
            SideBEntry(track=track_by_row[candidate.row.dataset_id], explainability_note=note)
        )
        previous_tempo = candidate.row.tempo
    return _respond(
        intent,
        len(side_a),
        result,
        entries,
        None,
        len(fitted),
        [p.candidate for p in picks],
    )
