import { isPlayable } from "../domain/trackMeta";
import { formatDuration } from "../lib/format";
import type { SideBEntry } from "../types/sideB";
import { CatalogPickBadge } from "./CatalogPickBadge";
import { MoodDataBadge } from "./MoodDataBadge";
import { AlbumArt } from "./TrackSearch";

interface SideBListProps {
  entries: readonly SideBEntry[];
}

/** Side B tracks with the note that explains each pick. User-facing text only as text nodes. */
export function SideBList({ entries }: SideBListProps) {
  return (
    <ol aria-label="Side B tracklist" className="flex flex-col gap-2">
      {entries.map(({ track, explainability_note, origin }, index) => (
        <li
          key={track.track_id}
          className="flex items-start gap-3 rounded border border-stone-700 bg-stone-800 p-2"
        >
          <span className="w-6 pt-1 text-right font-mono text-sm text-stone-500">{index + 1}</span>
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
              <MoodDataBadge track={track} />
              <CatalogPickBadge origin={origin} />
              {!isPlayable(track) && (
                <>
                  {" · "}
                  <span className="text-red-300">Unavailable</span>
                </>
              )}
            </p>
            {explainability_note !== "" && (
              <p className="mt-1 text-sm italic text-stone-300">{explainability_note}</p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
