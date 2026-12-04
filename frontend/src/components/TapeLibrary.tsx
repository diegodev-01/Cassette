import type { Mixtape } from "../domain/mixtape";
import type { TapeLibrary as TapeLibraryState } from "../hooks/useTapeLibrary";

interface TapeLibraryProps {
  library: TapeLibraryState;
  /** Id of the tape being edited, to mark it in the list. */
  currentTapeId: string | null;
  /** Called when a tape is about to load, after any confirmation. The drawer closes on it. */
  onLoadStarted?: () => void;
}

const BUTTON =
  "rounded border border-stone-600 px-3 py-1 font-mono text-sm text-stone-300 hover:border-amber-400 hover:text-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 disabled:cursor-not-allowed disabled:border-stone-700 disabled:text-stone-500";

function tapeTitle(tape: Mixtape): string {
  return tape.design.j_card.title || "Untitled tape";
}

function trackCount(count: number): string {
  return `${count} ${count === 1 ? "track" : "tracks"}`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
}

export function TapeLibrary({ library, currentTapeId, onLoadStarted }: TapeLibraryProps) {
  const { tapes, skipped, storageUnavailable, dirty, load, remove } = library;

  const handleLoad = (tape: Mixtape) => {
    if (dirty && !window.confirm(`Load "${tapeTitle(tape)}"? Your unsaved changes will be lost.`)) {
      return;
    }
    onLoadStarted?.();
    void load(tape.id);
  };

  const handleDelete = (tape: Mixtape) => {
    if (window.confirm(`Delete "${tapeTitle(tape)}" from this device? This can't be undone.`)) {
      void remove(tape.id);
    }
  };

  return (
    <section aria-label="Saved tapes" className="flex flex-col gap-3">
      {storageUnavailable && (
        <p className="font-mono text-sm text-stone-400">
          Saved tapes aren't available on this device.
        </p>
      )}
      {skipped > 0 && (
        <p className="font-mono text-sm text-stone-400">
          {skipped} saved {skipped === 1 ? "tape" : "tapes"} couldn't be read and{" "}
          {skipped === 1 ? "was" : "were"} skipped.
        </p>
      )}

      {tapes.length === 0 ? (
        !storageUnavailable && (
          <p className="font-mono text-sm text-stone-400">No saved tapes yet.</p>
        )
      ) : (
        <ul aria-label="Saved tapes list" className="flex flex-col gap-2">
          {tapes.map((tape) => (
            <li
              key={tape.id}
              className="flex flex-wrap items-center gap-3 rounded border border-stone-700 bg-stone-800 p-2"
            >
              <div className="min-w-0 flex-1 font-mono">
                <p className="truncate font-bold text-stone-100">
                  {tapeTitle(tape)}
                  {tape.id === currentTapeId && (
                    <span className="ml-2 text-xs font-normal text-amber-300">(open)</span>
                  )}
                </p>
                <p className="text-xs text-stone-400">
                  {tape.format} · Side A: {trackCount(tape.side_a.length)} ·{" "}
                  {tape.side_b.length > 0 ? `Side B: ${trackCount(tape.side_b.length)}` : "No Side B"}
                </p>
                <p className="text-xs text-stone-400">{formatDate(tape.updated_at)}</p>
              </div>
              <button type="button" onClick={() => handleLoad(tape)} className={BUTTON}>
                Load<span className="sr-only"> {tapeTitle(tape)}</span>
              </button>
              <button
                type="button"
                onClick={() => handleDelete(tape)}
                className={`${BUTTON} hover:border-red-400 hover:text-red-300`}
              >
                Delete<span className="sr-only"> {tapeTitle(tape)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
