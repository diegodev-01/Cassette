import { config } from "../config";
import { isTrackId } from "../domain/trackId";
import type { Track } from "../types/track";
import { apiHeaders } from "./headers";

/** The backend accepts up to 100 IDs per request. The client sends 50 at a time. */
export const RESOLVE_CHUNK_SIZE = 50;

export interface ResolveOptions {
  signal?: AbortSignal;
}

function isTrackLike(value: unknown): value is Track {
  if (typeof value !== "object" || value === null) return false;
  const track = value as Partial<Track>;
  return (
    typeof track.track_id === "string" &&
    typeof track.title === "string" &&
    typeof track.artist === "string" &&
    typeof track.playback === "object" &&
    track.playback !== null
  );
}

/** One `POST /tracks/resolve`. `null` when the backend is unreachable or answers badly. */
async function resolveChunk(ids: string[], signal: AbortSignal | undefined): Promise<Track[] | null> {
  let response: Response;
  try {
    response = await fetch(`${config.apiBaseUrl}/tracks/resolve`, {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ track_ids: ids }),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
  if (!response.ok) return null;

  let body: { tracks?: unknown };
  try {
    body = (await response.json()) as { tracks?: unknown };
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
  if (!body || !Array.isArray(body.tracks)) return null;
  return body.tracks.filter(isTrackLike);
}

/**
 * Resolves `track_id` values to fresh tracks (with a current `playback`) through
 * `POST /tracks/resolve`, in chunks of 50 sent one after another. The result follows the order
 * of `ids`. IDs the backend omits (not found, unplayable, timed out) are absent from the result,
 * and so are tracks it returns for IDs that were not requested.
 *
 * It never reports a backend failure: when the backend is unreachable, answers non-2xx or sends
 * an unexpected body, the affected chunk yields no tracks (so `[]` when it is down). Callers
 * compare the result with `ids` to tell the user which tracks could not be refreshed.
 * Each returned track has `playback.resolvedAt` set to the time its chunk was answered.
 * An aborted request rejects with the original `AbortError`.
 */
export async function resolveTracks(
  ids: readonly string[],
  { signal }: ResolveOptions = {},
): Promise<Track[]> {
  // Invalid IDs would make the backend answer 422 for the whole chunk, so they are not sent.
  const unique = [...new Set(ids)].filter(isTrackId);
  const found = new Map<string, Track>();

  for (let start = 0; start < unique.length; start += RESOLVE_CHUNK_SIZE) {
    signal?.throwIfAborted();
    const chunk = unique.slice(start, start + RESOLVE_CHUNK_SIZE);
    const tracks = await resolveChunk(chunk, signal);
    if (!tracks) continue;
    const requested = new Set(chunk);
    const resolvedAt = Date.now();
    for (const track of tracks) {
      if (requested.has(track.track_id) && !found.has(track.track_id)) {
        found.set(track.track_id, { ...track, playback: { ...track.playback, resolvedAt } });
      }
    }
  }

  return unique.flatMap((id) => {
    const track = found.get(id);
    return track ? [track] : [];
  });
}
