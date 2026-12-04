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
    body: "border-sky-100/50 bg-gradient-to-br from-sky-100/40 via-stone-300/25 to-sky-200/35",
    window: "border-sky-100/40 bg-stone-950/55",
    accent: "bg-stone-300/80",
  },
  matte_black: {
    label: "Matte black",
    body: "border-neutral-700 bg-neutral-900",
    window: "border-neutral-700 bg-neutral-950",
    accent: "bg-neutral-400",
  },
  bone_white: {
    label: "Bone white",
    body: "border-stone-300 bg-stone-100",
    window: "border-stone-400 bg-stone-700",
    accent: "bg-stone-200",
  },
  // Bright and saturated.
  neon: {
    label: "Neon Edition",
    body: "border-lime-300 bg-fuchsia-500",
    window: "border-lime-300 bg-fuchsia-950",
    accent: "bg-lime-300",
  },
  // Metallic gradient.
  gold: {
    label: "Gold Edition",
    body: "border-yellow-200 bg-gradient-to-br from-yellow-200 via-amber-400 to-yellow-600",
    window: "border-yellow-100 bg-amber-950/80",
    accent: "bg-yellow-100",
  },
};
