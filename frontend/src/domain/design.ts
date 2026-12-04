/**
 * Tape design: the visual config of a tape (shell, label template, labels, spine, side notes,
 * dedication). This is the versioned object the share payload carries (design.md "Tape Design
 * Model"). User text is only ever rendered as React text nodes.
 *
 * Version 2 added `label_template`, `spine` and `side_notes`. Version 1 designs (saved tapes and
 * share links made before) are still read: `parseTapeDesign` migrates them with defaults, and
 * everything is written as version 2.
 */

export const DESIGN_SCHEMA_VERSION = 2 as const;
/** The first design version. It is only ever read, never written. */
export const LEGACY_DESIGN_SCHEMA_VERSION = 1 as const;

export const SHELL_STYLES = ["clear_90s", "matte_black", "bone_white", "neon", "gold"] as const;
export const LABEL_TYPOGRAPHIES = ["marker", "typewriter", "pencil", "printed"] as const;
export const INK_COLORS = ["black", "blue", "red", "green"] as const;
export const LABEL_TEMPLATES = [
  "classic_lined",
  "minimal",
  "retro_stripe",
  "typewriter_card",
] as const;
export const SIDE_NOTE_IDS = ["a", "b"] as const;

export type ShellStyle = (typeof SHELL_STYLES)[number];
export type LabelTypography = (typeof LABEL_TYPOGRAPHIES)[number];
export type InkColor = (typeof INK_COLORS)[number];
export type LabelTemplate = (typeof LABEL_TEMPLATES)[number];
export type SideNoteId = (typeof SIDE_NOTE_IDS)[number];
export type LabelId = "j_card" | "center_sticker" | "spine";

/** Limits are counted in Unicode code points, so an emoji counts as 1. */
export const DESIGN_LIMITS = {
  jCardTitle: 30,
  stickerText: 20,
  spineText: 24,
  sideNote: 24,
  dedication: 80,
  dedicationLines: 4,
} as const;

export interface LabelStyle {
  readonly typography: LabelTypography;
  readonly ink: InkColor;
}

export interface JCardLabel extends LabelStyle {
  readonly title: string;
}

export interface StickerLabel extends LabelStyle {
  readonly text: string;
}

/** The spine text on the case and J-Card. Same shape as the sticker. */
export type SpineLabel = StickerLabel;

/** One short, single-line note for each face of the cassette. `""` means no note. */
export interface SideNotes {
  readonly a: string;
  readonly b: string;
}

export interface TapeDesign {
  readonly schema_version: typeof DESIGN_SCHEMA_VERSION;
  readonly shell: ShellStyle;
  readonly label_template: LabelTemplate;
  readonly j_card: JCardLabel;
  readonly center_sticker: StickerLabel;
  readonly spine: SpineLabel;
  readonly side_notes: SideNotes;
  /** At most 4 lines. `""` means no dedication. */
  readonly dedication: string;
}

export const DEFAULT_LABEL_TEMPLATE: LabelTemplate = "classic_lined";

export const DEFAULT_TAPE_DESIGN: TapeDesign = {
  schema_version: DESIGN_SCHEMA_VERSION,
  shell: "clear_90s",
  label_template: DEFAULT_LABEL_TEMPLATE,
  j_card: { title: "", typography: "marker", ink: "black" },
  center_sticker: { text: "", typography: "marker", ink: "black" },
  spine: { text: "", typography: "printed", ink: "black" },
  side_notes: { a: "", b: "" },
  dedication: "",
};

/** Maximum code points of the text field of each label. */
export function labelTextLimit(label: LabelId): number {
  switch (label) {
    case "j_card":
      return DESIGN_LIMITS.jCardTitle;
    case "spine":
      return DESIGN_LIMITS.spineText;
    default:
      return DESIGN_LIMITS.stickerText;
  }
}

export function codePointLength(text: string): number {
  return Array.from(text).length;
}

function truncateCodePoints(text: string, max: number): string {
  return Array.from(text).slice(0, max).join("");
}

// Control characters (incl. lone surrogates), bidi overrides/isolates/marks, BOM and
// line/paragraph separators. Tab, LF and CR are kept here and handled by the callers.
// ZWJ is kept so emoji sequences survive.
const STRIPPED =
  /(?![\t\n\r])[\p{Cc}\p{Cs}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\u2028\u2029\uFEFF]/gu;

/** NFC, strip unsafe characters, NFC again (stripping can leave new composable pairs). */
function normalize(text: string): string {
  return text.normalize("NFC").replace(STRIPPED, "").normalize("NFC");
}

/**
 * Full sanitization of a single-line field: NFC, strip control and bidi characters,
 * turn line breaks into spaces, collapse runs of spaces and tabs, trim, cap by code points.
 */
export function sanitizeText(input: string, max: number): string {
  const collapsed = normalize(input)
    .replace(/[ \t\r\n]+/g, " ")
    .trim();
  return truncateCodePoints(collapsed, max).trimEnd();
}

/**
 * Full sanitization of the dedication: like `sanitizeText`, but line breaks are kept
 * (CRLF and CR become LF), each line is trimmed, and at most 4 lines and 80 code points remain.
 */
export function sanitizeDedication(input: string): string {
  const lines = normalize(input)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim());
  const joined = lines.join("\n").trim().split("\n").slice(0, DESIGN_LIMITS.dedicationLines);
  return truncateCodePoints(joined.join("\n"), DESIGN_LIMITS.dedication).trimEnd();
}

/**
 * Input-time cap for a single-line field. Only enforces the length cap (and turns line
 * breaks into spaces), so typing a space still works.
 */
export function capText(input: string, max: number): string {
  return truncateCodePoints(input.replace(/\r\n?|\n/g, " "), max);
}

/** Input-time cap for the dedication: 4 lines and 80 code points, nothing else. */
export function capDedication(input: string): string {
  const lines = input.replace(/\r\n?/g, "\n").split("\n").slice(0, DESIGN_LIMITS.dedicationLines);
  return truncateCodePoints(lines.join("\n"), DESIGN_LIMITS.dedication);
}

/** A sanitized plain object, safe to pass to `JSON.stringify`. Always schema version 2. */
export function serializeTapeDesign(design: TapeDesign): TapeDesign {
  return {
    schema_version: DESIGN_SCHEMA_VERSION,
    shell: design.shell,
    label_template: design.label_template,
    j_card: {
      title: sanitizeText(design.j_card.title, DESIGN_LIMITS.jCardTitle),
      typography: design.j_card.typography,
      ink: design.j_card.ink,
    },
    center_sticker: {
      text: sanitizeText(design.center_sticker.text, DESIGN_LIMITS.stickerText),
      typography: design.center_sticker.typography,
      ink: design.center_sticker.ink,
    },
    spine: {
      text: sanitizeText(design.spine.text, DESIGN_LIMITS.spineText),
      typography: design.spine.typography,
      ink: design.spine.ink,
    },
    side_notes: {
      a: sanitizeText(design.side_notes.a, DESIGN_LIMITS.sideNote),
      b: sanitizeText(design.side_notes.b, DESIGN_LIMITS.sideNote),
    },
    dedication: sanitizeDedication(design.dedication),
  };
}

export function isOneOf<T extends string>(options: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (options as readonly string[]).includes(value);
}

type Dict = Record<string, unknown>;

function asRecord(value: unknown): Dict | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Dict;
}

/** A missing text field is `""`. Any other non-string is invalid (`null`). */
function readText(source: Dict, key: string): string | null {
  const value = source[key];
  if (value === undefined) return "";
  return typeof value === "string" ? value : null;
}

function readLabel(
  value: unknown,
  textKey: "title" | "text",
  max: number,
): { text: string; typography: LabelTypography; ink: InkColor } | null {
  const source = asRecord(value);
  if (!source) return null;
  const text = readText(source, textKey);
  if (text === null) return null;
  if (!isOneOf(LABEL_TYPOGRAPHIES, source.typography)) return null;
  if (!isOneOf(INK_COLORS, source.ink)) return null;
  return { text: sanitizeText(text, max), typography: source.typography, ink: source.ink };
}

/**
 * Parses untrusted data into a `TapeDesign` (always version 2). Never throws. Returns `null` for
 * a wrong type, an unknown `schema_version`, or an invalid enum. A version 1 design is migrated:
 * the template, spine and side notes take their defaults. A version 2 design must carry all of
 * them. Missing text becomes `""`, and text is sanitized. Unknown extra fields are dropped.
 */
export function parseTapeDesign(value: unknown): TapeDesign | null {
  try {
    const source = asRecord(value);
    if (!source) return null;
    const version = source.schema_version;
    if (version !== DESIGN_SCHEMA_VERSION && version !== LEGACY_DESIGN_SCHEMA_VERSION) return null;
    if (!isOneOf(SHELL_STYLES, source.shell)) return null;

    const jCard = readLabel(source.j_card, "title", DESIGN_LIMITS.jCardTitle);
    const sticker = readLabel(source.center_sticker, "text", DESIGN_LIMITS.stickerText);
    if (!jCard || !sticker) return null;

    const dedication = readText(source, "dedication");
    if (dedication === null) return null;

    let template: LabelTemplate = DEFAULT_LABEL_TEMPLATE;
    // Fresh objects, so a migrated design never shares state with `DEFAULT_TAPE_DESIGN`.
    let spine: SpineLabel = { ...DEFAULT_TAPE_DESIGN.spine };
    let sideNotes: SideNotes = { ...DEFAULT_TAPE_DESIGN.side_notes };

    if (version === DESIGN_SCHEMA_VERSION) {
      if (!isOneOf(LABEL_TEMPLATES, source.label_template)) return null;
      template = source.label_template;

      const spineLabel = readLabel(source.spine, "text", DESIGN_LIMITS.spineText);
      if (!spineLabel) return null;
      spine = { text: spineLabel.text, typography: spineLabel.typography, ink: spineLabel.ink };

      const notes = asRecord(source.side_notes);
      if (!notes) return null;
      const a = readText(notes, "a");
      const b = readText(notes, "b");
      if (a === null || b === null) return null;
      sideNotes = {
        a: sanitizeText(a, DESIGN_LIMITS.sideNote),
        b: sanitizeText(b, DESIGN_LIMITS.sideNote),
      };
    }

    return {
      schema_version: DESIGN_SCHEMA_VERSION,
      shell: source.shell,
      label_template: template,
      j_card: { title: jCard.text, typography: jCard.typography, ink: jCard.ink },
      center_sticker: { text: sticker.text, typography: sticker.typography, ink: sticker.ink },
      spine,
      side_notes: sideNotes,
      dedication: sanitizeDedication(dedication),
    };
  } catch {
    return null;
  }
}
