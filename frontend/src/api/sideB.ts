import { config } from "../config";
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

function parseProfileMatch(value: unknown): ProfileMatch | null {
  if (typeof value !== "object" || value === null) return null;
  const { matched, ignored } = value as Partial<ProfileMatch>;
  return isCount(matched) && isCount(ignored) ? { matched, ignored } : null;
}

function isEntry(value: unknown): value is SideBEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<SideBEntry>;
  return isTrackLike(entry.track) && typeof entry.explainability_note === "string";
}

/**
 * Calls `POST /recommend-side-b` and returns the entries with their explainability notes.
 * When `side_b_tracks` is empty, `reason` says why. An unknown reason becomes `null`.
 * A missing or malformed `profile_match` (an older backend) counts every Side A track as matched,
 * so no profile note is shown.
 * An aborted request rejects with the original `AbortError`.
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
    matched: request.side_a_tracks.length,
    ignored: 0,
  };
  return { side_b_tracks: body.side_b_tracks, reason, profile_match };
}
