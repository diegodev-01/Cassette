import type { TapeDesign } from "../domain/design";
import { INKS, PAPERS } from "../themes/ink";
import { SHELL_THEMES } from "../themes/shell";
import { TYPOGRAPHIES } from "../themes/typography";
import type { PlayerEngine } from "../player/engine";
import { TapeReels } from "./TapeReels";

interface TapePreviewProps {
  design: TapeDesign;
  /** When given, the reels follow this player. */
  engine?: PlayerEngine;
  /** A small cassette for the compact Deck. */
  compact?: boolean;
}

/**
 * Front of the cassette. The drawing is decorative (`aria-hidden`), and a visually hidden
 * caption gives the accessible summary. User text is rendered only as a text node. The reels are
 * still unless a player is given.
 */
export function TapePreview({ design, engine, compact = false }: TapePreviewProps) {
  const theme = SHELL_THEMES[design.shell];
  const sticker = design.center_sticker;
  const typography = TYPOGRAPHIES[sticker.typography];
  const ink = INKS[sticker.ink];

  return (
    <figure
      data-shell={design.shell}
      className={`flex flex-col gap-2 ${compact ? "w-32 shrink-0 sm:w-44" : ""}`}
    >
      <div
        aria-hidden="true"
        className={`relative mx-auto flex aspect-[8/5] w-full max-w-[15rem] sm:max-w-sm flex-col gap-3 overflow-hidden rounded-xl border-2 p-4 shadow-[0_18px_30px_-12px_rgb(0_0_0/0.7)] ${theme.body}`}
      >
        {/* Gloss across the top of the shell, and the four corner screws. */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-white/15 to-transparent" />
        {["left-2 top-2", "right-2 top-2", "bottom-2 left-2", "bottom-2 right-2"].map((position) => (
          <span
            key={position}
            className={`absolute h-2 w-2 rounded-full bg-black/40 ring-1 ring-white/20 ${position}`}
          />
        ))}
        <div
          className="mx-auto flex h-[34%] w-[85%] items-center justify-center overflow-hidden rounded px-2"
          style={{ backgroundColor: PAPERS.sticker }}
        >
          <span
            className="max-w-full truncate text-xl"
            style={{
              fontFamily: typography.fontFamily,
              color: ink.hex,
              unicodeBidi: "isolate",
            }}
          >
            {sticker.text}
          </span>
        </div>
        <div
          className={`mx-auto flex h-[38%] w-[70%] items-center justify-between rounded-full border px-4 ${theme.window}`}
        >
          <TapeReels accent={theme.accent} engine={engine} />
        </div>
        {/* Bottom edge of the cassette, where the tape head and capstan holes sit. */}
        <div className="pointer-events-none absolute inset-x-[22%] bottom-0 flex h-[13%] items-center justify-around rounded-t-md bg-black/25">
          <span className="h-2 w-2 rounded-full bg-black/50" />
          <span className="h-2.5 w-6 rounded-sm bg-black/50" />
          <span className="h-2 w-2 rounded-full bg-black/50" />
        </div>
      </div>
      <figcaption className="sr-only">
        Cassette preview, {theme.label} shell.{" "}
        {sticker.text === ""
          ? "The center sticker is blank."
          : `Center sticker reads: ${sticker.text}, in ${typography.label} typography, ${ink.label} ink.`}
      </figcaption>
    </figure>
  );
}
