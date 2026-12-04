import { config } from "../config";
import { parseOrigin } from "../domain/sideBOrigin";
import type {
  ProfileMatch,
  RecommendSideBRequest,
  RecommendSideBResponse,
  SideBEntry,
  SideBReason,
} from "../types/sideB";
import type { Track } from "../types/track";

export type {
  Intent,
  ProfileMatch,
  RecommendSideBRequest,
  RecommendSideBResponse,
  SideBEntry,
  SideBOrigin,
  SideBReason,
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

function isEntry(value: unknown): value is SideBEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<SideBEntry>;
  return isTrackLike(entry.track) && typeof entry.explainability_note === "string";
}

/**
 * Calls `POST /recommend-side-b` and returns the entries with their explainability notes.
 * When `side_b_tracks` is empty, `reason` says why. An unknown reason becomes `null`.
 * A missing or malformed `profile_match` (an older backend) counts every Side A track as exact, so
 * no profile line is shown. The older `{matched, ignored}` shape is read as `exact` and `ignored`.
 * An aborted request rejects with the original `AbortError`. Each entry's `origin` is `catalog`
 * unless the backend says `discovery`: a missing or unknown value maps to `catalog`.
 */
export async function recommendSideB(
  request: RecommendSideBRequest,
  { signal }: RecommendOptions = {},
): Promise<RecommendSideBResponse> {
  let response: Response;
  try {
    response = await fetch(`${config.apiBaseUrl}/recommend-side-b`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new SideBUnavailableError();
  }

  if (!response.ok) throw new SideBUnavailableError();

  type Body = { side_b_tracks?: unknown; reason?: unknown; profile_match?: unknown };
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
  // A missing or unknown `origin` (an older backend) is a catalog pick.
  const side_b_tracks = body.side_b_tracks.map((entry) => ({
    ...entry,
    origin: parseOrigin((entry as { origin?: unknown }).origin),
  }));
  return { side_b_tracks, reason, profile_match };
}
