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
 * newer query (or unmount) aborts the request still in flight.
 */
export function useTrackSearch(
  query: string,
  debounceMs: number = SEARCH_DEBOUNCE_MS,
): SearchState {
  const [state, setState] = useState<SearchState>({ status: "idle" });
  const trimmed = query.trim();

  useEffect(() => {
    if (!trimmed) {
      setState({ status: "idle" });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      setState({ status: "loading" });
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
