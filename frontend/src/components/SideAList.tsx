import { formatDuration } from "../lib/format";
import type { Track } from "../types/track";
import { AlbumArt } from "./TrackSearch";

interface SideAListProps {
  tracks: readonly Track[];
  onRemove: (trackId: string) => void;
}

export function SideAList({ tracks, onRemove }: SideAListProps) {
  if (tracks.length === 0) {
    return (
      <p className="font-mono text-sm text-stone-500">
        Side A is empty. Search for songs to add.
      </p>
    );
  }

  return (
    <ol aria-label="Side A tracklist" className="flex flex-col gap-2">
      {tracks.map((track, index) => (
        <li
          key={track.track_id}
          className="flex items-center gap-3 rounded border border-stone-700 bg-stone-800 p-2"
        >
          <span className="w-6 text-right font-mono text-sm text-stone-500">{index + 1}</span>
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
            onClick={() => onRemove(track.track_id)}
            className="shrink-0 rounded border border-stone-600 px-3 py-1 font-mono text-sm text-stone-300 hover:border-red-400 hover:text-red-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200"
          >
            Remove<span className="sr-only"> {track.title}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}
