import { useState } from "react";
import { useTrackSearch } from "../hooks/useTrackSearch";
import { formatDuration } from "../lib/format";
import type { Track } from "../types/track";

export const SEARCH_UNAVAILABLE_MESSAGE = "Search is unavailable right now";
export const NO_RESULTS_MESSAGE = "No playable tracks found";

interface TrackSearchProps {
  onAdd: (track: Track) => void;
}

export function TrackSearch({ onAdd }: TrackSearchProps) {
  const [query, setQuery] = useState("");
  const search = useTrackSearch(query);

  return (
    <section aria-labelledby="search-heading" className="flex flex-col gap-3">
      <h2 id="search-heading" className="font-mono text-lg font-bold text-amber-400">
        Search songs
      </h2>
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Artist or song title"
        aria-label="Search songs"
        className="rounded border border-stone-600 bg-stone-800 px-3 py-2 font-mono text-stone-100 placeholder:text-stone-500 focus:border-amber-400 focus:outline-none"
      />

      <div role="status" aria-live="polite" className="font-mono text-sm text-stone-400">
        {search.status === "loading" && "Searching…"}
        {search.status === "error" && SEARCH_UNAVAILABLE_MESSAGE}
        {search.status === "success" && search.tracks.length === 0 && NO_RESULTS_MESSAGE}
      </div>

      {search.status === "success" && search.tracks.length > 0 && (
        <ul aria-label="Search results" className="flex flex-col gap-2">
          {search.tracks.map((track) => (
            <TrackResult key={track.track_id} track={track} onAdd={onAdd} />
          ))}
        </ul>
      )}
    </section>
  );
}

function TrackResult({ track, onAdd }: { track: Track; onAdd: (track: Track) => void }) {
  return (
    <li className="flex items-center gap-3 rounded border border-stone-700 bg-stone-800 p-2">
      <AlbumArt track={track} />
      <div className="min-w-0 flex-1 font-mono">
        <p className="truncate font-bold text-stone-100">{track.title}</p>
        <p className="truncate text-sm text-stone-400">{track.artist}</p>
        <p className="text-xs text-stone-500">
          <span>{formatDuration(track.duration_sec)}</span>
          {" · "}
          <span className="rounded bg-stone-700 px-1 py-0.5 text-amber-300">
            {track.source_badge}
          </span>
        </p>
      </div>
      <button
        type="button"
        onClick={() => onAdd(track)}
        className="shrink-0 rounded bg-amber-500 px-3 py-1 font-mono text-sm font-bold text-stone-900 hover:bg-amber-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200"
      >
        Add<span className="sr-only"> {track.title}</span> to Side A
      </button>
    </li>
  );
}

export function AlbumArt({ track }: { track: Track }) {
  if (!track.album_art_url) {
    return (
      <div
        data-testid="album-art-placeholder"
        aria-hidden="true"
        className="flex h-12 w-12 shrink-0 items-center justify-center rounded bg-stone-700 text-xl text-stone-500"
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
      className="h-12 w-12 shrink-0 rounded object-cover"
    />
  );
}
