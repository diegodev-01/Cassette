import { DEFAULT_TAPE_DESIGN, DESIGN_LIMITS, type TapeDesign } from "../domain/design";
import type { Contact } from "../share/contact";
import { measureShare } from "../share/measure";
import type { ShareableTape } from "../share/payload";

/** Test helpers: tapes of a known size, to land on either side of the share limits. */

export const BASE = "https://mixtape.test/app/";

/** A small deterministic generator, so a tape has the same size on every run. */
function lcg(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state >>> 16;
  };
}

const ALPHANUM = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** Random-looking text that compresses badly, like worst-case labels. */
export function noise(count: number, seed = 1): string {
  const next = lcg(seed);
  return Array.from({ length: count }, () => ALPHANUM[next() % ALPHANUM.length]).join("");
}

/** The first `count` of a fixed list of 10-digit ids, which do not compress well. */
export function trackIds(count: number): string[] {
  const next = lcg(12345);
  return Array.from({ length: count }, () => {
    const digits = Array.from({ length: 9 }, () => next() % 10).join("");
    return `dz_${1 + (next() % 9)}${digits}`;
  });
}

export function tapeWith(count: number, design: TapeDesign = DEFAULT_TAPE_DESIGN): ShareableTape {
  return {
    format: "C-90",
    side_a: trackIds(count).map((track_id) => ({ track_id })),
    side_b: [],
    design,
  };
}

/** Label and dedication text at the limits, with the shell and typography of the default. */
export function designWithText(): TapeDesign {
  return {
    ...DEFAULT_TAPE_DESIGN,
    j_card: { ...DEFAULT_TAPE_DESIGN.j_card, title: noise(DESIGN_LIMITS.jCardTitle, 2) },
    center_sticker: { ...DEFAULT_TAPE_DESIGN.center_sticker, text: noise(DESIGN_LIMITS.stickerText, 3) },
    dedication: noise(DESIGN_LIMITS.dedication, 4),
  };
}

export const CONTACT: Contact = {
  fn: "Maria Fernandez",
  email: "maria.fernandez@example.com",
  tel: "+34 600 123 456",
};

/** The most Side A tracks (default design, no contact) whose link is at most `maxLength`. */
export function largestTapeUnder(maxLength: number): number {
  let count = 1;
  while (measureShare(tapeWith(count + 1), undefined, BASE).length <= maxLength) count += 1;
  return count;
}

/** The fewest Side A tracks (default design, no contact) whose link is at least `minLength`. */
export function smallestTapeFrom(minLength: number): number {
  let count = 1;
  while (measureShare(tapeWith(count), undefined, BASE).length < minLength) count += 1;
  return count;
}
