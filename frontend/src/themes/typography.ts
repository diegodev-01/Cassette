import type { LabelTypography } from "../domain/design";

/** Display name and CSS font stack of each label typography, with system fallbacks. */
export const TYPOGRAPHIES: Record<LabelTypography, { label: string; fontFamily: string }> = {
  marker: {
    label: "Marker",
    fontFamily: '"Permanent Marker", "Marker Felt", "Comic Sans MS", cursive',
  },
  typewriter: {
    label: "Typewriter",
    fontFamily: '"Special Elite", "Courier New", Courier, monospace',
  },
  pencil: {
    label: "Pencil",
    fontFamily: 'Caveat, "Segoe Print", "Bradley Hand", cursive',
  },
  /**
   * A clean printed face from the system stack, so it adds no font file and works offline.
   * The condensed faces come first where the system has them.
   */
  printed: {
    label: "Printed",
    fontFamily:
      '"Arial Narrow", "Helvetica Neue", Helvetica, Arial, "Liberation Sans Narrow", "Liberation Sans", sans-serif',
  },
};
