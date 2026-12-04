/**
 * The session history of Side B track IDs: the tracks that were on a Side B and were replaced,
 * regenerated or cleared away. It is sent as `exclude_track_ids` so they do not come back. It lives
 * in memory only, newest first, and never holds more than the backend accepts.
 */
export const MAX_EXCLUDED_IDS = 300;

function unique(ids: Iterable<string>): string[] {
  return [...new Set(ids)];
}

/** `ids` go to the front of `history` (newest first). Repeats keep their newest place. */
export function rememberIds(history: readonly string[], ids: readonly string[]): string[] {
  return unique([...ids, ...history]).slice(0, MAX_EXCLUDED_IDS);
}

/**
 * The `exclude_track_ids` of a regenerate request: the IDs that are on Side B now, then the
 * history, without repeats and capped at `MAX_EXCLUDED_IDS`. The current ones come first, so the
 * cap only ever drops the oldest history.
 */
export function exclusionList(current: readonly string[], history: readonly string[]): string[] {
  return unique([...current, ...history]).slice(0, MAX_EXCLUDED_IDS);
}
