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
      <h2 id="search-heading" className="font-display text-xl text-accent">
        Search songs
      </h2>
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Artist or song title"
        aria-label="Search songs"
        className="ui-field px-3 py-2 font-mono"
      />

      <div role="status" aria-live="polite" className="font-mono text-sm text-ink-muted">
        {search.status === "loading" && "Searching…"}
        {search.status === "error" && SEARCH_UNAVAILABLE_MESSAGE}
        {search.status === "success" && search.tracks.length === 0 && NO_RESULTS_MESSAGE}
      </div>

      {search.status === "success" && search.tracks.length > 0 && (
        <ul
          aria-label="Search results"
          // The list scrolls, so a keyboard user must be able to focus it and use the arrow keys, also
          // when every result is disabled ("Already on this tape").
          tabIndex={0}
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
    <li className="ui-row flex items-center gap-3 p-2">
      <AlbumArt track={track} />
      <div className="min-w-0 flex-1 font-mono">
        <p className="truncate font-bold text-ink">{track.title}</p>
        <p className="truncate text-sm text-ink-muted">{track.artist}</p>
        <p className="text-xs text-ink-muted">
          <span>{formatDuration(track.duration_sec)}</span>
          {" · "}
          <span className="ui-chip ui-chip-source">
            {track.source_badge}
          </span>
          <MoodDataBadge track={track} />
        </p>
        {!availability.canAdd && (
          <p id={hintId} className="text-xs text-danger">
            {availability.message}
          </p>
        )}
      </div>
      <button
        type="button"
        disabled={!availability.canAdd}
        aria-describedby={availability.canAdd ? undefined : hintId}
        onClick={() => onAdd(track)}
        className="ui-button ui-button-primary ui-button-sm shrink-0"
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
        className="ui-well flex h-12 w-12 shrink-0 items-center justify-center text-xl text-ink-muted"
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
