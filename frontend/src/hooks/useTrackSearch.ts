import { useEffect, useState } from "react";
import { searchTracks } from "../api/search";
import type { Track } from "../types/track";

export const SEARCH_DEBOUNCE_MS = 300;

export type SearchState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "success"; tracks: Track[] }
  | { status: "error" };

/**
 * Debounced search. Empty or whitespace-only input never hits the API, and a
 * newer query (or unmount) aborts the request still in flight. As soon as the
 * trimmed query changes to a new non-empty value, the previous results are
 * dropped and the state is `loading`, so stale results cannot be acted on
 * during the debounce.
 */
export function useTrackSearch(
  query: string,
  debounceMs: number = SEARCH_DEBOUNCE_MS,
): SearchState {
  const trimmed = query.trim();
  const [state, setState] = useState<SearchState>(idleOrLoading(trimmed));
  const [previousQuery, setPreviousQuery] = useState(trimmed);

  // Adjust state during render (not in an effect) so the stale results are
  // never committed for a query they do not belong to.
  if (previousQuery !== trimmed) {
    setPreviousQuery(trimmed);
    setState(idleOrLoading(trimmed));
  }

  useEffect(() => {
    if (!trimmed) return;

    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchTracks(trimmed, { signal: controller.signal }).then(
        (tracks) => {
          if (!controller.signal.aborted) setState({ status: "success", tracks });
        },
        () => {
          // Aborted requests are stale. Anything else is shown as one neutral message.
          if (!controller.signal.aborted) setState({ status: "error" });
        },
      );
    }, debounceMs);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed, debounceMs]);

  return state;
}

function idleOrLoading(trimmed: string): SearchState {
  return trimmed ? { status: "loading" } : { status: "idle" };
}
