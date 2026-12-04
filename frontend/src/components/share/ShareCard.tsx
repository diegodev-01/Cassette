import { excerpt, tapeName, trackCount } from "../../lib/shareText";
import type { ShareableTape } from "../../share/payload";
import { TapePreview } from "../TapePreview";

/** How much of the dedication the card shows. */
export const DEDICATION_EXCERPT_CHARS = 80;

interface ShareCardProps {
  tape: ShareableTape;
}

/**
 * The tape as a card: a small cassette in the current shell and label template (with the note of
 * Side A on it), the J-Card title, the format, the track counts, both side notes and the start of
 * the dedication. It reuses the cassette preview at a smaller size.
 * The drawing is decorative, so the card's text carries the information. Everything the user
 * wrote is rendered as text.
 */
export function ShareCard({ tape }: ShareCardProps) {
  const { design } = tape;
  const dedication = excerpt(design.dedication, DEDICATION_EXCERPT_CHARS);
  const sideB = tape.side_b.length;
  const { a: noteA, b: noteB } = design.side_notes;

  return (
    <figure
      aria-label="Tape card"
      className="flex items-center gap-4 rounded-panel border border-line bg-surface-raised p-3"
    >
      <div aria-hidden="true" className="shrink-0">
        <TapePreview design={design} compact side="A" />
      </div>
      <figcaption className="flex min-w-0 flex-1 flex-col gap-1 font-mono">
        <span className="truncate font-bold text-ink" style={{ unicodeBidi: "isolate" }}>
          {tapeName(design)}
        </span>
        <span className="text-xs text-ink-muted">
          {tape.format} · Side A: {trackCount(tape.side_a.length)} ·{" "}
          {sideB > 0 ? `Side B: ${trackCount(sideB)}` : "No Side B"}
        </span>
        {(noteA !== "" || noteB !== "") && (
          <span
            data-testid="card-notes"
            className="flex flex-col text-xs text-ink-muted"
            style={{ unicodeBidi: "isolate" }}
          >
            {noteA !== "" && <span>A: {noteA}</span>}
            {noteB !== "" && <span>B: {noteB}</span>}
          </span>
        )}
        {dedication !== "" && (
          <span
            data-testid="card-dedication"
            className="text-xs text-ink-muted italic"
            style={{ unicodeBidi: "isolate" }}
          >
            “{dedication}”
          </span>
        )}
      </figcaption>
    </figure>
  );
}
