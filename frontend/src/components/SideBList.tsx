import { isPlayable } from "../domain/trackMeta";
import { formatDuration } from "../lib/format";
import {
  SIDE_B_GENERATING_REASON,
  SIDE_B_REPLACE_BUSY_REASON,
  SIDE_B_REPLACE_PLAYING_REASON,
} from "../lib/sideBMessages";
import type { SideBEntry } from "../types/sideB";
import { CatalogPickBadge } from "./CatalogPickBadge";
import { MoodDataBadge } from "./MoodDataBadge";
import { AlbumArt } from "./TrackSearch";

export interface SideBReplaceControls {
  /** `track_id` of the row being replaced now, or `null`. Only one replace runs at a time. */
  pendingId: string | null;
  /** A Side B request is running, so no row can be replaced. */
  blocked: boolean;
  onReplace: (index: number) => void;
}

interface SideBListProps {
  entries: readonly SideBEntry[];
  /** `track_id` of the Side B track that is playing now. It cannot be replaced. */
  playingId?: string | null;
  /** Without it the rows have no replace button. */
  replace?: SideBReplaceControls;
  /** Short neutral messages shown on a row, by `track_id`. */
  rowMessages?: Readonly<Record<string, string>>;
}

const ROW_BUTTON =
  "shrink-0 rounded border border-stone-600 px-3 py-1 font-mono text-sm text-stone-300 hover:border-amber-400 hover:text-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 aria-disabled:cursor-not-allowed aria-disabled:border-stone-700 aria-disabled:text-stone-500 aria-disabled:hover:border-stone-700 aria-disabled:hover:text-stone-500";

/** Side B tracks with the note that explains each pick. User-facing text only as text nodes. */
export function SideBList({ entries, playingId = null, replace, rowMessages = {} }: SideBListProps) {
  return (
    <ol aria-label="Side B tracklist" className="flex flex-col gap-2">
      {entries.map(({ track, explainability_note, origin }, index) => {
        const trackId = track.track_id;
        const pending = replace?.pendingId === trackId;
        const playing = playingId === trackId;
        const message = rowMessages[trackId];
        const reasonId = `replace-reason-${trackId}`;
        // Why the replace button is off, if it is. The order is the order of importance.
        const reason = playing
          ? SIDE_B_REPLACE_PLAYING_REASON
          : pending || !replace
            ? null
            : replace.pendingId !== null
              ? SIDE_B_REPLACE_BUSY_REASON
              : replace.blocked
                ? SIDE_B_GENERATING_REASON
                : null;
        const off = playing || pending || reason !== null;

        return (
          <li
            key={trackId}
            aria-busy={pending || undefined}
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
              <div role="status" aria-live="polite" className="text-xs text-stone-400">
                {pending ? "Replacing…" : message}
              </div>
            </div>
            {replace && (
              <div className="flex shrink-0 flex-col items-end gap-1">
                <button
                  type="button"
                  aria-disabled={off}
                  aria-busy={pending || undefined}
                  aria-label={`Replace ${track.title}`}
                  aria-describedby={reason !== null ? reasonId : undefined}
                  onClick={() => {
                    if (!off) replace.onReplace(index);
                  }}
                  className={ROW_BUTTON}
                >
                  Replace
                </button>
                {reason !== null &&
                  (playing ? (
                    <p id={reasonId} className="text-xs text-stone-400">
                      {reason}
                    </p>
                  ) : (
                    <span id={reasonId} className="sr-only">
                      {reason}
                    </span>
                  ))}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
