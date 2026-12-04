import { serializeTapeDesign, type TapeDesign } from "../domain/design";
import { MIXTAPE_SCHEMA_VERSION, type Mixtape } from "../domain/mixtape";
import type { TapeState } from "./tapeReducer";

/**
 * Builds the record to save from the tape and design state. It keeps only `track_id` references
 * (plus the Side B notes, origins and languages, and the Side B language selection), never track
 * data or `playback`. A selection of "any language" is not written. When `existing` is given (the
 * saved version of the tape being edited), the record keeps its `id` and `created_at`.
 */
export function buildMixtape(
  tape: TapeState,
  design: TapeDesign,
  existing?: Mixtape,
  now: Date = new Date(),
): Mixtape {
  const timestamp = now.toISOString();
  return {
    schema_version: MIXTAPE_SCHEMA_VERSION,
    id: existing?.id ?? tape.tapeId ?? crypto.randomUUID(),
    format: tape.format,
    side_a: tape.sideA.map((track) => ({ track_id: track.track_id })),
    side_b: tape.sideB.map((entry) => ({
      track_id: entry.track.track_id,
      explainability_note: entry.explainability_note,
      origin: entry.origin,
      ...(entry.language ? { language: entry.language } : {}),
    })),
    ...(tape.sideBLanguages.length > 0 ? { side_b_languages: [...tape.sideBLanguages] } : {}),
    design: serializeTapeDesign(design),
    created_at: existing?.created_at ?? timestamp,
    updated_at: timestamp,
  };
}
