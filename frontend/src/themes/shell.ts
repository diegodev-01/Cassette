import type { ShellStyle } from "../domain/design";

/**
 * How a shell looks in the SVG cassette. Colours are plain hex values and opacities, so the
 * five finishes are drawn with gradients and opacity only. The `ShellStyle` enum stays the
 * contract: this module only maps it to a finish.
 */
export interface ShellFinish {
  /** The three stops of the shell gradient, from the top left to the bottom right. */
  stops: readonly [string, string, string];
  /** Opacity of the shell body. Below 1 the internals show through (clear and neon plastic). */
  opacity: number;
  /** Outline of the shell. */
  edge: string;
  /** Highlight along the top edge, from 0 (none) to 1. */
  gloss: number;
  /** Fine horizontal grain, for metal. 0 for none. */
  grain: number;
  /** Screw heads, and the slot cut in them. */
  screw: string;
  screwSlot: string;
  /** Plastic of the reel hubs, and their spokes. */
  hub: string;
  hubSpoke: string;
  /** What shows through the window and the head opening: the dark inside of the shell. */
  inside: string;
}

export interface ShellTheme {
  /** Display name shown in the UI. */
  label: string;
  /** What the finish is, in a few words. The swatch shows it under the name. */
  description: string;
  finish: ShellFinish;
}

export const SHELL_THEMES: Record<ShellStyle, ShellTheme> = {
  // Clear smoky acrylic: translucent, with the internals visible through it.
  clear_90s: {
    label: "Clear plastic 90s",
    description: "Clear smoky acrylic",
    finish: {
      stops: ["#c6d2d8", "#7e8d95", "#a9b9c1"],
      opacity: 0.46,
      edge: "#e3eef2",
      gloss: 0.35,
      grain: 0,
      screw: "#aab4b9",
      screwSlot: "#3b4348",
      hub: "#e8eef0",
      hubSpoke: "#56626a",
      inside: "#16191b",
    },
  },
  matte_black: {
    label: "Matte black",
    description: "Matte black plastic",
    finish: {
      stops: ["#2b2c30", "#1a1b1e", "#101113"],
      opacity: 1,
      edge: "#44454a",
      gloss: 0.06,
      grain: 0,
      screw: "#6c6e74",
      screwSlot: "#16171a",
      hub: "#d9dade",
      hubSpoke: "#2a2b2f",
      inside: "#08080a",
    },
  },
  // Cream, vintage.
  bone_white: {
    label: "Bone white",
    description: "Cream vintage",
    finish: {
      stops: ["#f3ead4", "#e6dcc2", "#d2c6a6"],
      opacity: 1,
      edge: "#b8ab89",
      gloss: 0.25,
      grain: 0,
      screw: "#a89c7c",
      screwSlot: "#5d5439",
      hub: "#f6f1e2",
      hubSpoke: "#7a6f52",
      inside: "#1b1814",
    },
  },
  // Translucent neon.
  neon: {
    label: "Neon Edition",
    description: "Translucent neon",
    finish: {
      stops: ["#ff5af4", "#c014d6", "#ff7af7"],
      opacity: 0.78,
      edge: "#c4ff4d",
      gloss: 0.3,
      grain: 0,
      screw: "#e8ffa8",
      screwSlot: "#5a1163",
      hub: "#f4ffd0",
      hubSpoke: "#6a1a73",
      inside: "#1d0620",
    },
  },
  // Metallic.
  gold: {
    label: "Gold Edition",
    description: "Metallic",
    finish: {
      stops: ["#fff1a6", "#e9b52a", "#a9780a"],
      opacity: 1,
      edge: "#fff6c9",
      gloss: 0.38,
      grain: 0.22,
      screw: "#fff0b0",
      screwSlot: "#6b4a06",
      hub: "#fff4c2",
      hubSpoke: "#7a5608",
      inside: "#1a1204",
    },
  },
};
