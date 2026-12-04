import { describe, expect, it } from "vitest";
import { DEFAULT_TAPE_DESIGN, DESIGN_LIMITS, codePointLength, type TapeDesign } from "../domain/design";
import { CONTACT_LIMITS } from "./contact";
import { MAX_SHARE_URL_LENGTH, decodeSharePayload, encodeShareUrl, type ShareableTape } from "./payload";

/**
 * Measures the URL of a worst-case tape (schema version 2: every text field at its maximum)
 * against the 1000-character cap (design.md "Sharing").
 * The numbers are printed so they can be recorded. The test fails only when the encoding is
 * wrong or when a variant's fit changes: a tape that does not fit is refused, and the cap is a
 * product decision.
 */

const BASE = "https://mixtape.example/";

/** A small deterministic generator, so the measurement is the same on every run. */
function lcg(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
}

/** Distinct CJK characters (3 UTF-8 octets each), like text typed by someone who writes them. */
function cjk(count: number, next: () => number): string {
  return Array.from({ length: count }, () => String.fromCodePoint(0x4e00 + (next() % 0x51a5))).join("");
}

const ALPHANUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
function ascii(count: number, next: () => number): string {
  return Array.from({ length: count }, () => ALPHANUM[next() % ALPHANUM.length]).join("");
}

/**
 * 9–10 digit native ids, like Deezer's `dz_3135556123`. Every digit is drawn independently, so
 * the ids compress no better than real ones would (real ids share prefixes, a little better).
 */
function realisticIds(count: number, next: () => number): string[] {
  const digit = () => (next() >>> 16) % 10;
  const seen = new Set<string>();
  while (seen.size < count) {
    const length = 9 + ((next() >>> 16) % 2);
    const digits = [1 + ((next() >>> 16) % 9), ...Array.from({ length: length - 1 }, digit)];
    seen.add(`dz_${digits.join("")}`);
  }
  return [...seen];
}

type TextKind = "multibyte" | "ascii";

function worstCase(kind: TextKind, withContact: boolean) {
  const next = lcg(2024);
  const text = (count: number) => (kind === "multibyte" ? cjk(count, next) : ascii(count, next));
  const ids = realisticIds(50, next);

  const design: TapeDesign = {
    ...DEFAULT_TAPE_DESIGN,
    shell: "neon",
    label_template: "typewriter_card",
    j_card: { title: text(DESIGN_LIMITS.jCardTitle), typography: "typewriter", ink: "green" },
    center_sticker: { text: text(DESIGN_LIMITS.stickerText), typography: "pencil", ink: "red" },
    spine: { text: text(DESIGN_LIMITS.spineText), typography: "printed", ink: "blue" },
    side_notes: { a: text(DESIGN_LIMITS.sideNote), b: text(DESIGN_LIMITS.sideNote) },
    // 4 lines and 80 code points in all, so 3 are line breaks.
    dedication: [text(19), text(19), text(19), text(20)].join("\n"),
  };
  expect(codePointLength(design.dedication)).toBe(DESIGN_LIMITS.dedication);
  for (const field of [design.spine.text, design.side_notes.a, design.side_notes.b]) {
    expect(codePointLength(field)).toBe(24);
  }

  const tape: ShareableTape = {
    format: "C-90",
    side_a: ids.slice(0, 25).map((track_id) => ({ track_id })),
    side_b: ids.slice(25).map((track_id) => ({ track_id, explainability_note: "", origin: "catalog" })),
    design,
  };

  const email = `${ascii(CONTACT_LIMITS.email - "@mail.example".length, next)}@mail.example`;
  const contact = withContact
    ? { fn: text(CONTACT_LIMITS.fn), email, tel: `+${"1234567890".repeat(3)}`.slice(0, CONTACT_LIMITS.tel) }
    : undefined;
  if (contact) {
    expect(codePointLength(contact.fn)).toBe(CONTACT_LIMITS.fn);
    expect(contact.email).toHaveLength(CONTACT_LIMITS.email);
    expect(contact.tel).toHaveLength(CONTACT_LIMITS.tel);
  }
  return { tape, contact };
}

function measure(label: string, kind: TextKind, withContact: boolean): number {
  const { tape, contact } = worstCase(kind, withContact);
  const result = encodeShareUrl(tape, contact, BASE);
  if (!result.ok && result.reason === "invalid_contact") throw new Error("the test contact is invalid");
  const verdict = result.ok ? "fits" : "TOO LARGE";
  // eslint-disable-next-line no-console
  console.info(`[share-size] ${label}: ${result.length} characters (${verdict}, cap ${MAX_SHARE_URL_LENGTH})`);

  // Whatever the size, a URL that was produced must decode back to the same tape.
  if (result.ok) {
    const decoded = decodeSharePayload(result.url.slice(result.url.indexOf("#")));
    expect(decoded?.a).toEqual(tape.side_a.map((entry) => entry.track_id));
    expect(decoded?.b).toEqual(tape.side_b.map((entry) => entry.track_id));
    expect(decoded?.c?.fn).toBe(contact?.fn);
  } else {
    expect(result.reason).toBe("too_large");
    expect(result).not.toHaveProperty("url");
  }
  return result.length;
}

describe("share URL size, C-90 with 25 + 25 tracks and every text at its maximum", () => {
  // Design schema v2 limits: 30 + 20 + 24 (spine) + 24 + 24 (side notes) + 80 code points.
  // None of the four fits the cap with 50 tracks. Under v1 the ASCII tape without a contact did
  // (985 characters). The v2 keys alone cost about 110 characters, and the new text about 2.5
  // characters per character typed. Such a tape is refused by the Share modal, and the size meter
  // tells the user why (design.md "Player and Sharing"). The cap itself is not raised.
  it("multi-byte text with a maximum contact is too large", () => {
    const length = measure("multi-byte text + max contact", "multibyte", true);
    expect(length).toBeGreaterThan(MAX_SHARE_URL_LENGTH);
  });

  it("ASCII text with a maximum contact is too large", () => {
    const length = measure("ASCII text + max contact", "ascii", true);
    expect(length).toBeGreaterThan(MAX_SHARE_URL_LENGTH);
  });

  it("multi-byte text with no contact is too large", () => {
    const length = measure("multi-byte text, no contact", "multibyte", false);
    expect(length).toBeGreaterThan(MAX_SHARE_URL_LENGTH);
  });

  it("ASCII text with no contact is too large (it fit under schema v1, at 985)", () => {
    const length = measure("ASCII text, no contact", "ascii", false);
    expect(length).toBeGreaterThan(MAX_SHARE_URL_LENGTH);
  });

  it("orders the measurements: removing the contact or using ASCII never makes the URL longer", () => {
    const lengths = {
      multiContact: measure("multi-byte + contact (again)", "multibyte", true),
      multiNone: measure("multi-byte, no contact (again)", "multibyte", false),
      asciiContact: measure("ASCII + contact (again)", "ascii", true),
      asciiNone: measure("ASCII, no contact (again)", "ascii", false),
    };
    expect(lengths.multiNone).toBeLessThan(lengths.multiContact);
    expect(lengths.asciiContact).toBeLessThan(lengths.multiContact);
    expect(lengths.asciiNone).toBeLessThan(lengths.multiNone);
    expect(lengths.asciiNone).toBeLessThan(lengths.asciiContact);
  });
});

describe("how many tracks fit with every v2 text field at its maximum", () => {
  it("measures the largest ASCII tape, no contact, as tracks are taken away", () => {
    const { tape } = worstCase("ascii", false);
    const all = [...tape.side_a, ...tape.side_b];
    let fits = 0;
    for (let count = 1; count <= all.length; count += 1) {
      const half = Math.ceil(count / 2);
      const next: ShareableTape = {
        ...tape,
        side_a: all.slice(0, half),
        side_b: all.slice(half, count).map((entry) => ({ ...entry, explainability_note: "", origin: "catalog" as const })),
      };
      if (!encodeShareUrl(next, undefined, BASE).ok) break;
      fits = count;
    }
    // eslint-disable-next-line no-console
    console.info(`[share-size] v2 text at maximum, ASCII, no contact: up to ${fits} tracks fit`);
    expect(fits).toBeGreaterThan(0);
    expect(fits).toBeLessThan(50);
  });
});

describe("how many tracks fit in 1000 characters", () => {
  it("measures the largest tape with the default design, realistic ids and no contact", () => {
    const next = lcg(7);
    const ids = realisticIds(100, next);
    let fits = 0;
    for (let count = 1; count <= ids.length; count += 1) {
      const half = Math.ceil(count / 2);
      const tape: ShareableTape = {
        format: "C-90",
        side_a: ids.slice(0, half).map((track_id) => ({ track_id })),
        side_b: ids.slice(half, count).map((track_id) => ({ track_id, explainability_note: "", origin: "catalog" })),
        design: DEFAULT_TAPE_DESIGN,
      };
      if (!encodeShareUrl(tape, undefined, BASE).ok) break;
      fits = count;
    }
    // eslint-disable-next-line no-console
    console.info(`[share-size] default design, no contact: up to ${fits} tracks fit (split across both sides)`);
    expect(fits).toBeGreaterThan(0);
  });
});
