import { config } from "../config";
import { languageTier, parseLanguage } from "../domain/language";
import { parseOrigin } from "../domain/sideBOrigin";
import type {
  FallbackReason,
  LanguageCode,
  LanguageMix,
  ProfileMatch,
  RecommendSideBRequest,
  RecommendSideBResponse,
  ReplaceSideBRequest,
  ReplaceSideBResponse,
  SideBEntry,
  SideBReason,
  SourceMix,
} from "../types/sideB";
import type { Track } from "../types/track";
import { apiHeaders } from "./headers";

export type {
  FallbackReason,
  Intent,
  LanguageCode,
  LanguageMix,
  ProfileMatch,
  RecommendSideBRequest,
  RecommendSideBResponse,
  ReplaceReason,
  ReplaceSideBRequest,
  ReplaceSideBResponse,
  SideBEntry,
  SideBOrigin,
  SideBReason,
  SourceMix,
} from "../types/sideB";

export interface RecommendOptions {
  signal?: AbortSignal;
}

/** The backend is unreachable, answered non-2xx (including 422), or sent an unexpected body. */
export class SideBUnavailableError extends Error {
  constructor(message = "Side B is unavailable") {
    super(message);
    this.name = "SideBUnavailableError";
  }
}

const REASONS: readonly SideBReason[] = [
  "insufficient_audio_features",
  "dataset_unavailable",
  "no_candidates",
  "no_playable_matches",
];

function isTrackLike(value: unknown): value is Track {
  if (typeof value !== "object" || value === null) return false;
  const track = value as Partial<Track>;
  return (
    typeof track.track_id === "string" &&
    typeof track.title === "string" &&
    typeof track.artist === "string" &&
    typeof track.duration_sec === "number" &&
    typeof track.playback === "object" &&
    track.playback !== null
  );
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Reads `profile_match`. The current shape is `{exact, estimated, ignored, estimated_by}`. The
 * previous one, `{matched, ignored}`, is read with `matched` as `exact`. Anything else (missing,
 * null, negative or fractional counts, `estimated_by` that does not add up) returns null.
 */
function parseProfileMatch(value: unknown): ProfileMatch | null {
  if (!isRecord(value)) return null;
  const { exact, estimated, ignored, estimated_by, matched } = value;

  if (exact === undefined && estimated === undefined && estimated_by === undefined) {
    // The previous contract.
    return isCount(matched) && isCount(ignored)
      ? { exact: matched, estimated: 0, ignored, estimated_by: { artist: 0, genre: 0, default: 0 } }
      : null;
  }

  if (!isCount(exact) || !isCount(estimated) || !isCount(ignored) || !isRecord(estimated_by)) {
    return null;
  }
  const { artist, genre } = estimated_by;
  const byDefault = estimated_by.default;
  if (!isCount(artist) || !isCount(genre) || !isCount(byDefault)) return null;
  if (artist + genre + byDefault !== estimated) return null;
  return { exact, estimated, ignored, estimated_by: { artist, genre, default: byDefault } };
}

const FALLBACK_REASONS: readonly FallbackReason[] = [
  "none",
  "too_few_live",
  "live_timeout",
  "live_rate_limited",
  "live_error",
  "live_disabled",
];

/** Reads `fallback_reason`. A missing or unknown value (an older backend) is `none`. */
function parseFallbackReason(value: unknown): FallbackReason {
  return FALLBACK_REASONS.find((known) => known === value) ?? "none";
}

/**
 * Reads `source_mix`. A missing or malformed one, or one that does not add up to the number of
 * entries, is derived from the entries' origins.
 */
function parseSourceMix(value: unknown, entries: readonly SideBEntry[]): SourceMix {
  if (isRecord(value)) {
    const { live, catalog } = value;
    if (isCount(live) && isCount(catalog) && live + catalog === entries.length) {
      return { live, catalog };
    }
  }
  const catalog = entries.filter((entry) => entry.origin === "catalog").length;
  return { live: entries.length - catalog, catalog };
}

/**
 * Reads `language_mix`. A missing or malformed one, or one that does not add up to the number of
 * entries, is derived from the entries' languages and the requested ones.
 */
function parseLanguageMix(
  value: unknown,
  entries: readonly SideBEntry[],
  requested: readonly LanguageCode[],
): LanguageMix {
  if (isRecord(value)) {
    const { in_pool, unknown, out_of_pool } = value;
    if (
      isCount(in_pool) &&
      isCount(unknown) &&
      isCount(out_of_pool) &&
      in_pool + unknown + out_of_pool === entries.length
    ) {
      return { in_pool, unknown, out_of_pool };
    }
  }
  const mix: LanguageMix = { in_pool: 0, unknown: 0, out_of_pool: 0 };
  for (const entry of entries) {
    const tier = languageTier(entry.language, requested);
    mix[tier === "in" ? "in_pool" : tier === "unknown" ? "unknown" : "out_of_pool"] += 1;
  }
  return mix;
}

/** Reads `language_fallback`. Missing or malformed: true when any entry is out of the requested pool. */
function parseLanguageFallback(
  value: unknown,
  entries: readonly SideBEntry[],
  requested: readonly LanguageCode[],
): boolean {
  if (typeof value === "boolean") return value;
  return entries.some((entry) => languageTier(entry.language, requested) === "out");
}

function isEntry(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<SideBEntry>;
  return isTrackLike(entry.track) && typeof entry.explainability_note === "string";
}

/**
 * An entry as the backend sent it, with a clean `origin`: `live` (or the legacy `discovery`) is
 * `live`, and a missing or unknown value (an older backend) is `catalog`.
 *
 * Its track's `playback.resolvedAt` is set to `resolvedAt`, the time the response arrived. Side B
 * tracks are resolved by the backend for this very request (or taken from its live cache, which
 * keeps them 5 minutes by default and 10 at most), so their `playback` URL is as fresh as a `POST
 * /tracks/resolve` answer would be. This lets the player start a row inside the click, with no
 * request first. It is safe because a URL that turns out to be stale (a Deezer preview link
 * expires after about 15 minutes, and the cache's default age is 5) fails to load, and the player
 * then re-resolves it once before skipping the track. That re-resolve is the safety net.
 */
function readEntry(value: unknown, resolvedAt: number): SideBEntry {
  const entry = value as SideBEntry;
  return {
    ...entry,
    track: { ...entry.track, playback: { ...entry.track.playback, resolvedAt } },
    origin: parseOrigin((value as { origin?: unknown }).origin),
    language: parseLanguage((value as { language?: unknown }).language),
  };
}

/**
 * Calls `POST /recommend-side-b` and returns the entries with their explainability notes.
 * When `side_b_tracks` is empty, `reason` says why. An unknown reason becomes `null`.
 * A missing or malformed `profile_match` (an older backend) counts every Side A track as exact, so
 * no profile line is shown. The older `{matched, ignored}` shape is read as `exact` and `ignored`.
 * An aborted request rejects with the original `AbortError`. Each entry's `origin` is `live` when
 * the backend says `live` (or the legacy `discovery`), and `catalog` for a missing or unknown
 * value. `source_mix` is derived from the entries when it is missing, and an unknown
 * `fallback_reason` is `none`. Each entry's `language` is a supported code or `null`, and
 * `language_mix` and `language_fallback` are derived from the entries and `request.languages` when
 * the body lacks them (an older backend).
 */
export async function recommendSideB(
  request: RecommendSideBRequest,
  { signal }: RecommendOptions = {},
): Promise<RecommendSideBResponse> {
  let response: Response;
  try {
    response = await fetch(`${config.apiBaseUrl}/recommend-side-b`, {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(request),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new SideBUnavailableError();
  }

  if (!response.ok) throw new SideBUnavailableError();

  type Body = {
    side_b_tracks?: unknown;
    reason?: unknown;
    profile_match?: unknown;
    source_mix?: unknown;
    fallback_reason?: unknown;
    language_mix?: unknown;
    language_fallback?: unknown;
  };
  let body: Body;
  try {
    body = (await response.json()) as Body;
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new SideBUnavailableError();
  }
  if (!body || !Array.isArray(body.side_b_tracks) || !body.side_b_tracks.every(isEntry)) {
    throw new SideBUnavailableError();
  }

  const reason = REASONS.find((known) => known === body.reason) ?? null;
  const profile_match = parseProfileMatch(body.profile_match) ?? {
    exact: request.side_a_tracks.length,
    estimated: 0,
    ignored: 0,
    estimated_by: { artist: 0, genre: 0, default: 0 },
  };
  const resolvedAt = Date.now();
  const side_b_tracks = body.side_b_tracks.map((entry) => readEntry(entry, resolvedAt));
  const requested = request.languages ?? [];
  return {
    side_b_tracks,
    reason,
    profile_match,
    source_mix: parseSourceMix(body.source_mix, side_b_tracks),
    fallback_reason: parseFallbackReason(body.fallback_reason),
    language_mix: parseLanguageMix(body.language_mix, side_b_tracks, requested),
    language_fallback: parseLanguageFallback(body.language_fallback, side_b_tracks, requested),
  };
}

/**
 * Calls `POST /recommend-side-b/replace` to swap one track of the current Side B. The answer has
 * the replacement `entry`, or `entry: null` with `reason: "no_replacement"` when nothing else fits
 * (a normal result, not an error). A missing or malformed `profile_match` is read as in
 * `recommendSideB`, and an unknown `fallback_reason` is `none`. The entry's `origin` is read the
 * same way. A network failure, a non-2xx status (including 422) or a malformed body throws
 * `SideBUnavailableError`, and an aborted request rejects with the original `AbortError`.
 */
export async function replaceSideBTrack(
  request: ReplaceSideBRequest,
  { signal }: RecommendOptions = {},
): Promise<ReplaceSideBResponse> {
  let response: Response;
  try {
    response = await fetch(`${config.apiBaseUrl}/recommend-side-b/replace`, {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(request),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new SideBUnavailableError();
  }

  if (!response.ok) throw new SideBUnavailableError();

  type Body = {
    entry?: unknown;
    reason?: unknown;
    profile_match?: unknown;
    fallback_reason?: unknown;
  };
  let body: Body;
  try {
    body = (await response.json()) as Body;
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new SideBUnavailableError();
  }
  if (!isRecord(body)) throw new SideBUnavailableError();

  const hasEntry = body.entry !== null && body.entry !== undefined;
  if (hasEntry && !isEntry(body.entry)) throw new SideBUnavailableError();

  return {
    entry: hasEntry ? readEntry(body.entry, Date.now()) : null,
    reason: hasEntry ? null : "no_replacement",
    profile_match: parseProfileMatch(body.profile_match) ?? {
      exact: request.side_a_tracks.length,
      estimated: 0,
      ignored: 0,
      estimated_by: { artist: 0, genre: 0, default: 0 },
    },
    fallback_reason: parseFallbackReason(body.fallback_reason),
  };
}
