import { useState } from "react";
import { useTrackSearch } from "../hooks/useTrackSearch";
import { formatDuration } from "../lib/format";
import type { Track } from "../types/track";
import { MoodDataBadge } from "./MoodDataBadge";

export const SEARCH_UNAVAILABLE_MESSAGE = "Search is unavailable right now";
export const NO_RESULTS_MESSAGE = "No playable tracks found";

export type AddAvailability = { canAdd: true } | { canAdd: false; message: string };

const ALWAYS_AVAILABLE = (): AddAvailability => ({ canAdd: true });

interface TrackSearchProps {
  onAdd: (track: Track) => void;
  /** Tells the list whether a result can be added, and why not. */
  getAddAvailability?: (track: Track) => AddAvailability;
}

export function TrackSearch({ onAdd, getAddAvailability = ALWAYS_AVAILABLE }: TrackSearchProps) {
  const [query, setQuery] = useState("");
  const search = useTrackSearch(query);

  return (
    <section aria-labelledby="search-heading" className="flex flex-col gap-3">
      <h2 id="search-heading" className="font-display text-xl text-amber-400">
        Search songs
      </h2>
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Artist or song title"
        aria-label="Search songs"
        className="rounded border border-stone-600 bg-stone-800 px-3 py-2 font-mono text-stone-100 placeholder:text-stone-400 focus:border-amber-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200"
      />

      <div role="status" aria-live="polite" className="font-mono text-sm text-stone-400">
        {search.status === "loading" && "Searching…"}
        {search.status === "error" && SEARCH_UNAVAILABLE_MESSAGE}
        {search.status === "success" && search.tracks.length === 0 && NO_RESULTS_MESSAGE}
      </div>

      {search.status === "success" && search.tracks.length > 0 && (
        <ul
          aria-label="Search results"
          className="flex max-h-[min(20rem,38dvh)] flex-col gap-2 overflow-y-auto overscroll-contain pr-1"
        >
          {search.tracks.map((track) => (
            <TrackResult
              key={track.track_id}
              track={track}
              availability={getAddAvailability(track)}
              onAdd={onAdd}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

interface TrackResultProps {
  track: Track;
  availability: AddAvailability;
  onAdd: (track: Track) => void;
}

function TrackResult({ track, availability, onAdd }: TrackResultProps) {
  const hintId = `add-hint-${track.track_id}`;
  return (
    <li className="flex items-center gap-3 rounded border border-stone-700 bg-stone-800 p-2">
      <AlbumArt track={track} />
      <div className="min-w-0 flex-1 font-mono">
        <p className="truncate font-bold text-stone-100">{track.title}</p>
        <p className="truncate text-sm text-stone-400">{track.artist}</p>
        <p className="text-xs text-stone-400">
          <span>{formatDuration(track.duration_sec)}</span>
          {" · "}
          <span className="rounded bg-stone-700 px-1 py-0.5 text-amber-300">
            {track.source_badge}
          </span>
          <MoodDataBadge track={track} />
        </p>
        {!availability.canAdd && (
          <p id={hintId} className="text-xs text-red-400">
            {availability.message}
          </p>
        )}
      </div>
      <button
        type="button"
        disabled={!availability.canAdd}
        aria-describedby={availability.canAdd ? undefined : hintId}
        onClick={() => onAdd(track)}
        className="shrink-0 rounded bg-amber-500 px-3 py-1 font-mono text-sm font-bold text-stone-900 hover:bg-amber-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 disabled:cursor-not-allowed disabled:bg-stone-700 disabled:text-stone-400"
      >
        Add<span className="sr-only"> {track.title}</span>
        <span className="max-sm:sr-only"> to Side A</span>
      </button>
    </li>
  );
}

export function AlbumArt({ track }: { track: Track }) {
  // The URL that failed to load. Keeping the URL (not a flag) means a new cover gets a fresh try.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  if (!track.album_art_url || failedUrl === track.album_art_url) {
    return (
      <div
        data-testid="album-art-placeholder"
        aria-hidden="true"
        className="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-stone-700 text-xl text-stone-400"
      >
        ♪
      </div>
    );
  }
  return (
    <img
      src={track.album_art_url}
      alt={`Album art for ${track.title}`}
      loading="lazy"
      onError={() => setFailedUrl(track.album_art_url)}
      className="h-12 w-12 shrink-0 rounded object-cover"
    />
  );
}
