import { serializeTapeDesign, type TapeDesign } from "../domain/design";
import type { Mixtape } from "../domain/mixtape";
import type { TapeState } from "./tapeReducer";

/**
 * A string that changes whenever the saved content of a tape changes: format, the `track_id`
 * lists of both sides, the Side B notes and the design. `id`, `tapeId` and timestamps are left
 * out. The editor compares the current signature with the one of the last saved or loaded tape
 * to know whether there are unsaved changes.
 */
function signature(
  format: string,
  sideA: readonly string[],
  sideB: readonly { id: string; note: string }[],
  design: TapeDesign,
): string {
  return JSON.stringify([format, sideA, sideB.map((e) => [e.id, e.note]), serializeTapeDesign(design)]);
}

export function stateSignature(tape: TapeState, design: TapeDesign): string {
  return signature(
    tape.format,
    tape.sideA.map((track) => track.track_id),
    tape.sideB.map((entry) => ({ id: entry.track.track_id, note: entry.explainability_note })),
    design,
  );
}

export function mixtapeSignature(mixtape: Mixtape): string {
  return signature(
    mixtape.format,
    mixtape.side_a.map((entry) => entry.track_id),
    mixtape.side_b.map((entry) => ({ id: entry.track_id, note: entry.explainability_note })),
    mixtape.design,
  );
}
