import { config } from "../config";
import type { SearchResponse, Track } from "../types/track";
import { apiHeaders } from "./headers";

export const DEFAULT_SEARCH_LIMIT = 20;

export interface SearchOptions {
  limit?: number;
  signal?: AbortSignal;
}

/** The backend is unreachable, answered non-2xx, or sent an unexpected body. */
export class SearchUnavailableError extends Error {
  constructor(message = "Search is unavailable") {
    super(message);
    this.name = "SearchUnavailableError";
  }
}

/**
 * Calls `GET /search?q=&limit=` and returns the normalized tracks.
 * An aborted request rejects with the original `AbortError`.
 */
export async function searchTracks(
  query: string,
  { limit = DEFAULT_SEARCH_LIMIT, signal }: SearchOptions = {},
): Promise<Track[]> {
  const params = new URLSearchParams({ q: query, limit: String(limit) });

  let response: Response;
  try {
    response = await fetch(`${config.apiBaseUrl}/search?${params}`, {
      headers: apiHeaders(),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new SearchUnavailableError();
  }

  if (!response.ok) throw new SearchUnavailableError();

  let body: Partial<SearchResponse>;
  try {
    body = (await response.json()) as Partial<SearchResponse>;
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new SearchUnavailableError();
  }
  if (!body || !Array.isArray(body.tracks)) throw new SearchUnavailableError();
  return body.tracks;
}
