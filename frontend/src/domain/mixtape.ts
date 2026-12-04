/**
 * A saved tape: the record kept in IndexedDB. It holds `track_id` references, never track data
 * or `playback` URLs (design.md "Player and Sharing"). Track metadata is cached separately.
 */
import { isOneOf, parseTapeDesign, sanitizeText, type TapeDesign } from "./design";
import { parseLanguage, parseLanguageSelection } from "./language";
import { parseOrigin } from "./sideBOrigin";
import { TAPE_FORMAT_IDS, type TapeFormat } from "./tape";
import { MAX_TRACKS_PER_SIDE, isTrackId } from "./trackId";
import type { LanguageCode, SideBOrigin } from "../types/sideB";

export const MIXTAPE_SCHEMA_VERSION = 1 as const;

/** Longest stored explainability note, in code points. Backend notes are far shorter. */
export const MAX_NOTE_LENGTH = 500;

export interface SideAEntry {
  readonly track_id: string;
}

export interface SideBRef {
  readonly track_id: string;
  readonly explainability_note: string;
  /** Older tapes have no `origin`: `parseMixtape` reads them as `catalog`. */
  readonly origin: SideBOrigin;
  /** The detected language of the track. Absent for older tapes and for tracks of unknown language. */
  readonly language?: LanguageCode;
}

export interface Mixtape {
  readonly schema_version: typeof MIXTAPE_SCHEMA_VERSION;
  /** From `crypto.randomUUID()`. */
  readonly id: string;
  readonly format: TapeFormat;
  readonly side_a: readonly SideAEntry[];
  /** An empty list means the tape has no Side B. */
  readonly side_b: readonly SideBRef[];
  /**
   * The languages Side B was restricted to, in display order. Absent (older tapes) or empty means
   * any language. It is not part of the share payload.
   */
  readonly side_b_languages?: readonly LanguageCode[];
  readonly design: TapeDesign;
  /** ISO 8601 strings. */
  readonly created_at: string;
  readonly updated_at: string;
}

const MIXTAPE_ID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Dict = Record<string, unknown>;

function asRecord(value: unknown): Dict | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Dict;
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && value !== "" && !Number.isNaN(Date.parse(value));
}

/**
 * Reads a list of entries. `null` when it is not an array, is over the cap, or holds an invalid
 * entry. A repeated `track_id` keeps its first occurrence. Only the allowed keys are copied,
 * which also drops any `playback` key.
 */
function readSide<T extends { readonly track_id: string }>(
  value: unknown,
  readEntry: (entry: Dict) => T | null,
): T[] | null {
  if (!Array.isArray(value) || value.length > MAX_TRACKS_PER_SIDE) return null;
  const seen = new Set<string>();
  const entries: T[] = [];
  for (const raw of value) {
    const record = asRecord(raw);
    if (!record) return null;
    const entry = readEntry(record);
    if (!entry) return null;
    if (seen.has(entry.track_id)) continue;
    seen.add(entry.track_id);
    entries.push(entry);
  }
  return entries;
}

/**
 * Parses untrusted data (an IndexedDB record) into a `Mixtape`. Never throws. Returns `null` for
 * a wrong type, an unknown `schema_version`, a bad `id`, `format`, `track_id` or date, more than
 * 100 tracks on a side, or an invalid design. `playback` keys are stripped.
 */
export function parseMixtape(value: unknown): Mixtape | null {
  try {
    const source = asRecord(value);
    if (!source) return null;
    if (source.schema_version !== MIXTAPE_SCHEMA_VERSION) return null;

    const { id } = source;
    if (typeof id !== "string" || !MIXTAPE_ID_REGEX.test(id)) return null;
    if (!isOneOf(TAPE_FORMAT_IDS, source.format)) return null;
    if (!isIsoDate(source.created_at) || !isIsoDate(source.updated_at)) return null;

    const sideA = readSide<SideAEntry>(source.side_a, (entry) =>
      isTrackId(entry.track_id) ? { track_id: entry.track_id } : null,
    );
    // A missing `side_b` is no Side B.
    const sideB = readSide<SideBRef>(source.side_b ?? [], (entry) => {
      if (!isTrackId(entry.track_id) || typeof entry.explainability_note !== "string") return null;
      const language = parseLanguage(entry.language);
      return {
        track_id: entry.track_id,
        explainability_note: sanitizeText(entry.explainability_note, MAX_NOTE_LENGTH),
        origin: parseOrigin(entry.origin),
        ...(language ? { language } : {}),
      };
    });
    if (!sideA || !sideB) return null;

    const design = parseTapeDesign(source.design);
    if (!design) return null;

    // A missing or invalid selection is "any language": it never makes the tape unreadable.
    const sideBLanguages = parseLanguageSelection(source.side_b_languages);

    return {
      schema_version: MIXTAPE_SCHEMA_VERSION,
      id,
      format: source.format,
      side_a: sideA,
      side_b: sideB,
      ...(sideBLanguages && sideBLanguages.length > 0 ? { side_b_languages: sideBLanguages } : {}),
      design,
      created_at: source.created_at,
      updated_at: source.updated_at,
    };
  } catch {
    return null;
  }
}
