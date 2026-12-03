import { describe, expect, it } from "vitest";
import { INK_COLORS } from "../domain/design";
import { contrastRatio } from "../lib/contrast";
import { INKS, PAPERS } from "./ink";

const WCAG_AA_NORMAL_TEXT = 4.5;

describe("ink palette", () => {
  it("has a hex value and a label for every ink", () => {
    expect(Object.keys(INKS).sort()).toEqual([...INK_COLORS].sort());
    for (const ink of INK_COLORS) {
      expect(INKS[ink].hex).toMatch(/^#[0-9a-f]{6}$/i);
      expect(INKS[ink].label).not.toBe("");
    }
  });

  const pairs = INK_COLORS.flatMap((ink) =>
    Object.entries(PAPERS).map(([paper, paperHex]) => [ink, paper, paperHex] as const),
  );

  it.each(pairs)("%s ink on %s paper meets WCAG 4.5:1", (ink, _paper, paperHex) => {
    expect(contrastRatio(INKS[ink].hex, paperHex)).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
  });
});
