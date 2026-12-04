import type { InkColor } from "../domain/design";

/** Display name and hex value of each ink. */
export const INKS: Record<InkColor, { label: string; hex: string }> = {
  black: { label: "Black", hex: "#1a1a1a" },
  blue: { label: "Blue", hex: "#1e3a8a" },
  red: { label: "Red", hex: "#9b1c1c" },
  green: { label: "Green", hex: "#166534" },
};

/** Paper colors that labels are written on. */
export const PAPERS = {
  /** J-Card paper. */
  jCard: "#f5f0e1",
  /** Center sticker paper. */
  sticker: "#fbfaf4",
} as const;
