/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio } from "./contrast";

// Read from disk (tests run from the frontend folder): Vitest does not return CSS source for
// `?raw` imports of .css files.
const indexCss = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");

/** The `--color-*` tokens of `src/index.css`, the one place they are defined. */
const tokens: Record<string, string> = {};
for (const match of indexCss.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
  tokens[match[1]] = match[2];
}
const color = (name: string): string => {
  const value = tokens[name];
  if (!value) throw new Error(`Missing design token --color-${name}`);
  return value;
};

/** WCAG 2.x: normal text 4.5:1, large text and UI components 3:1. */
const TEXT = 4.5;
const UI = 3;

/** Every surface that text sits on in the console. */
const DARK_SURFACES = ["chassis", "chassis-hi", "surface", "surface-raised", "surface-inset", "chip"];
const METAL_SURFACES = ["metal", "metal-hi", "metal-lo"];

type Pair = [foreground: string, background: string, min: number];

const pairs: Pair[] = [
  // Text tiers on every dark surface.
  ...["ink", "ink-soft", "ink-muted", "accent", "accent-strong"].flatMap((fg): Pair[] =>
    DARK_SURFACES.map((bg): Pair => [fg, bg, TEXT]),
  ),
  // Danger text, on the surfaces where it appears.
  ...["surface", "surface-raised", "surface-inset", "chassis-hi"].map((bg): Pair => ["danger", bg, TEXT]),
  // Disabled text is exempt from WCAG, but it stays readable.
  ...["surface", "surface-raised", "surface-inset"].map((bg): Pair => ["ink-faint", bg, UI]),
  // Labels on keys and the primary button.
  ["on-accent", "accent", TEXT],
  ["on-accent", "accent-strong", TEXT],
  // Engraving on the brushed aluminium faceplate, over its lightest and darkest parts.
  ...METAL_SURFACES.map((bg): Pair => ["on-metal", bg, TEXT]),
  // VFD text on its glass.
  ["vfd", "vfd-bg", TEXT],
  ["vfd-label", "vfd-bg", TEXT],
  // Paper (J-Card, back case).
  ["on-paper", "paper", TEXT],
  ["on-paper-muted", "paper", TEXT],
  // UI components: control borders, LED outlines, the REC LED and the focus ring.
  ...["surface", "surface-raised", "surface-inset", "chassis"].map((bg): Pair => ["line-strong", bg, UI]),
  ...["surface", "surface-raised", "surface-inset", "chassis"].map((bg): Pair => ["focus", bg, UI]),
  ["accent", "surface-inset", UI],
  ["rec", "surface-inset", UI],
  ["ink-faint", "surface-inset", UI],
  ["vfd", "surface-inset", UI],
];

describe("design token contrast", () => {
  it.each(pairs)("%s on %s is at least %s:1", (foreground, background, min) => {
    expect(contrastRatio(color(foreground), color(background))).toBeGreaterThanOrEqual(min);
  });

  // Colours of the deck that are not tokens: the lightest and darkest parts of a key face and of the bay.
  describe("deck colours written in deck.css", () => {
    const KEY_TOP = "#3d4046";
    const KEY_LATCHED = "#202226";
    const BAY_TOP = "#17191c";
    const BAY_BOTTOM = "#101214";
    it.each<[string, string, string, number]>([
      ["ink", "ink", KEY_TOP, TEXT],
      ["accent-strong (hover)", "accent-strong", KEY_TOP, TEXT],
      ["accent (latched label)", "accent", KEY_LATCHED, TEXT],
      ["ink-faint (disabled)", "ink-faint", "#26282c", UI],
      ["ink", "ink", BAY_TOP, TEXT],
      ["ink-muted", "ink-muted", BAY_TOP, TEXT],
      ["ink-muted", "ink-muted", BAY_BOTTOM, TEXT],
      ["accent", "accent", BAY_BOTTOM, TEXT],
      ["danger", "danger", BAY_TOP, TEXT],
    ])("%s on %s is at least the minimum", (_name, foreground, background, min) => {
      expect(contrastRatio(color(foreground), background)).toBeGreaterThanOrEqual(min);
    });
  });

  it("covers the focus ring against the dark button faces it is drawn next to", () => {
    // The ring sits in the gap around a key, so the key face is not its background.
    expect(contrastRatio(color("focus"), color("chassis"))).toBeGreaterThanOrEqual(UI);
  });

  it("reports the actual ratios (documentation, not an assertion)", () => {
    const report = pairs.map(([fg, bg]) => `${fg} on ${bg}: ${contrastRatio(color(fg), color(bg)).toFixed(2)}`);
    expect(report.length).toBe(pairs.length);
  });
});
