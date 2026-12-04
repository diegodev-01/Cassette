import type { LabelTemplate } from "../domain/design";
import { PAPERS } from "./ink";

/**
 * How each label template looks. The `LabelTemplate` enum stays the contract: this module only
 * maps it to paper colours and the colours of the decoration drawn on them.
 *
 * `paper` is what text is written on, so every ink must reach 4.5:1 on every paper (the test in
 * `template.test.ts` checks the whole grid). The decoration (`rule`, `stripes`) is never under
 * text: the cassette label keeps it above or below the text rows (see `LabelArt.tsx`).
 */
export interface LabelTemplateTheme {
  /** Display name shown in the picker. */
  label: string;
  /** One line that says how it looks. */
  description: string;
  paper: {
    /** The cassette's center sticker and side note. */
    sticker: string;
    /** The J-Card title. */
    jCard: string;
    /** The spine of the case. */
    spine: string;
  };
  /** Ruled lines, and the hairline of the minimal label. */
  rule: string;
  /** Printed stripes, or the heading rule of the typewriter card. */
  stripes: readonly string[];
}

export const LABEL_TEMPLATE_THEMES: Record<LabelTemplate, LabelTemplateTheme> = {
  classic_lined: {
    label: "Classic lined",
    description: "Cream paper with ruled lines",
    paper: { sticker: PAPERS.sticker, jCard: PAPERS.jCard, spine: PAPERS.jCard },
    rule: "#1c1917",
    stripes: [],
  },
  minimal: {
    label: "Minimal",
    description: "Plain white, nothing else",
    paper: { sticker: "#ffffff", jCard: "#fafafa", spine: "#fafafa" },
    rule: "#1c1917",
    stripes: [],
  },
  retro_stripe: {
    label: "Retro stripe",
    description: "Warm paper with three printed stripes",
    paper: { sticker: "#fff8e8", jCard: "#fff4dc", spine: "#fff4dc" },
    rule: "#1c1917",
    stripes: ["#e4572e", "#f3a712", "#2e86ab"],
  },
  typewriter_card: {
    label: "Typewriter card",
    description: "Aged index card with a red heading rule",
    paper: { sticker: "#efe7d0", jCard: "#ece3c8", spine: "#ece3c8" },
    rule: "#1c1917",
    stripes: ["#b3261e"],
  },
};

/** The papers a template writes on, for tests that walk every ink on every paper. */
export function templatePapers(template: LabelTemplate): string[] {
  const { paper } = LABEL_TEMPLATE_THEMES[template];
  return [paper.sticker, paper.jCard, paper.spine];
}
