import type { Mixtape } from "../domain/mixtape";
import type { TapeLibrary as TapeLibraryState } from "../hooks/useTapeLibrary";

interface TapeLibraryProps {
  library: TapeLibraryState;
  /** Id of the tape being edited, to mark it in the list. */
  currentTapeId: string | null;
  /** A tape needs at least one Side A track to be saved. */
  canSave: boolean;
}

const BUTTON =
  "rounded border border-stone-600 px-3 py-1 font-mono text-sm text-stone-300 hover:border-amber-400 hover:text-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 disabled:cursor-not-allowed disabled:border-stone-700 disabled:text-stone-600";

function tapeTitle(tape: Mixtape): string {
  return tape.design.j_card.title || "Untitled tape";
}

function trackCount(count: number): string {
  return `${count} ${count === 1 ? "track" : "tracks"}`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
}

export function TapeLibrary({ library, currentTapeId, canSave }: TapeLibraryProps) {
  const { tapes, skipped, status, storageUnavailable, saving, dirty, startNew, save, load, remove } =
    library;

  const handleNew = () => {
    if (dirty && !window.confirm("Start a new tape? Your unsaved changes will be lost.")) return;
    startNew();
  };

  const handleLoad = (tape: Mixtape) => {
    if (dirty && !window.confirm(`Load "${tapeTitle(tape)}"? Your unsaved changes will be lost.`)) {
      return;
    }
    void load(tape.id);
  };

  const handleDelete = (tape: Mixtape) => {
    if (window.confirm(`Delete "${tapeTitle(tape)}" from this device? This can't be undone.`)) {
      void remove(tape.id);
    }
  };

  return (
    <section aria-labelledby="library-heading" className="flex flex-col gap-3">
      <h2 id="library-heading" className="font-mono text-lg font-bold text-amber-400">
        Saved tapes
      </h2>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void save()}
          disabled={!canSave || saving || storageUnavailable}
          aria-describedby={canSave ? undefined : "save-hint"}
          className={BUTTON}
        >
          Save tape
        </button>
        <button type="button" onClick={handleNew} className={BUTTON}>
          New tape
        </button>
        {!canSave && (
          <p id="save-hint" className="font-mono text-xs text-stone-500">
            Add a track to Side A to save the tape.
          </p>
        )}
      </div>

      {status && (
        <p role="status" className="font-mono text-sm text-stone-300">
          {status}
        </p>
      )}
      {storageUnavailable && (
        <p className="font-mono text-sm text-stone-400">
          Saved tapes aren't available on this device.
        </p>
      )}
      {skipped > 0 && (
        <p role="status" className="font-mono text-sm text-stone-400">
          {skipped} saved {skipped === 1 ? "tape" : "tapes"} couldn't be read and{" "}
          {skipped === 1 ? "was" : "were"} skipped.
        </p>
      )}

      {tapes.length === 0 ? (
        !storageUnavailable && (
          <p className="font-mono text-sm text-stone-500">No saved tapes yet.</p>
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
                <p className="text-xs text-stone-500">{formatDate(tape.updated_at)}</p>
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
