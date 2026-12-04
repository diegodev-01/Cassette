import type { ShellStyle } from "../domain/design";

/**
 * Visual theme of each shell. Class names are literal strings so Tailwind can find them.
 * The `ShellStyle` enum stays the contract: this module only maps it to classes.
 */
export interface ShellTheme {
  /** Display name shown in the UI. */
  label: string;
  /** Cassette body (front plate). */
  body: string;
  /** The tape window. */
  window: string;
  /** Reel hubs and small details. */
  accent: string;
}

export const SHELL_THEMES: Record<ShellStyle, ShellTheme> = {
  // Translucent clear plastic: the desk shows through the shell.
  clear_90s: {
    label: "Clear plastic 90s",
    body: "border-[#e0f2fe]/50 bg-gradient-to-br from-[#e0f2fe]/40 via-[#d6d3d1]/25 to-[#bae6fd]/35",
    window: "border-[#e0f2fe]/40 bg-[#0c0a09]/55",
    accent: "bg-[#d6d3d1]/80",
  },
  matte_black: {
    label: "Matte black",
    body: "border-[#404040] bg-[#171717]",
    window: "border-[#404040] bg-[#0a0a0a]",
    accent: "bg-[#a3a3a3]",
  },
  bone_white: {
    label: "Bone white",
    body: "border-[#d6d3d1] bg-[#f5f5f4]",
    window: "border-[#a8a29e] bg-[#44403c]",
    accent: "bg-[#e7e5e4]",
  },
  // Bright and saturated.
  neon: {
    label: "Neon Edition",
    body: "border-[#bef264] bg-[#d946ef]",
    window: "border-[#bef264] bg-[#4a044e]",
    accent: "bg-[#bef264]",
  },
  // Metallic gradient.
  gold: {
    label: "Gold Edition",
    body: "border-[#fef08a] bg-gradient-to-br from-[#fef08a] via-[#fbbf24] to-[#ca8a04]",
    window: "border-[#fef9c3] bg-[#451a03]/80",
    accent: "bg-[#fef9c3]",
  },
};
