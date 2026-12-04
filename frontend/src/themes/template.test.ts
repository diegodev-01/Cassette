import { describe, expect, it } from "vitest";
import { INK_COLORS, LABEL_TEMPLATES } from "../domain/design";
import { contrastRatio } from "../lib/contrast";
import { INKS, PAPERS } from "./ink";
import { LABEL_TEMPLATE_THEMES, templatePapers } from "./template";

const WCAG_AA_NORMAL_TEXT = 4.5;

describe("label template themes", () => {
  it("has a name, a description and papers for every template", () => {
    expect(Object.keys(LABEL_TEMPLATE_THEMES).sort()).toEqual([...LABEL_TEMPLATES].sort());
    for (const id of LABEL_TEMPLATES) {
      const theme = LABEL_TEMPLATE_THEMES[id];
      expect(theme.label, id).not.toBe("");
      expect(theme.description, id).not.toBe("");
      for (const paper of Object.values(theme.paper)) expect(paper).toMatch(/^#[0-9a-f]{6}$/i);
      for (const stripe of theme.stripes) expect(stripe).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it("keeps the classic lined template on the papers of the original design", () => {
    const { paper } = LABEL_TEMPLATE_THEMES.classic_lined;
    expect(paper.sticker).toBe(PAPERS.sticker);
    expect(paper.jCard).toBe(PAPERS.jCard);
  });

  it("gives the retro stripe three stripes and the typewriter card one rule", () => {
    expect(LABEL_TEMPLATE_THEMES.retro_stripe.stripes).toHaveLength(3);
    expect(LABEL_TEMPLATE_THEMES.typewriter_card.stripes).toHaveLength(1);
    expect(LABEL_TEMPLATE_THEMES.classic_lined.stripes).toHaveLength(0);
    expect(LABEL_TEMPLATE_THEMES.minimal.stripes).toHaveLength(0);
  });

  // Every ink on every paper of every template, the same check the ink palette has on its own.
  const grid = LABEL_TEMPLATES.flatMap((template) =>
    INK_COLORS.flatMap((ink) =>
      templatePapers(template).map((paper) => [template, ink, paper] as const),
    ),
  );

  it("covers 4 templates x 4 inks x 3 papers", () => {
    expect(grid).toHaveLength(4 * 4 * 3);
  });

  it.each(grid)("%s: %s ink on %s paper meets WCAG 4.5:1", (_template, ink, paper) => {
    expect(contrastRatio(INKS[ink].hex, paper)).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
  });
});
