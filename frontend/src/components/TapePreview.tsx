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
}

/**
 * Front of the cassette. The drawing is decorative (`aria-hidden`), and a visually hidden
 * caption gives the accessible summary. User text is rendered only as a text node. The reels are
 * still unless a player is given.
 */
export function TapePreview({ design, engine }: TapePreviewProps) {
  const theme = SHELL_THEMES[design.shell];
  const sticker = design.center_sticker;
  const typography = TYPOGRAPHIES[sticker.typography];
  const ink = INKS[sticker.ink];

  return (
    <figure data-shell={design.shell} className="flex flex-col gap-2">
      <div
        aria-hidden="true"
        className={`mx-auto flex aspect-[8/5] w-full max-w-sm flex-col gap-3 rounded-xl border-2 p-4 shadow-lg ${theme.body}`}
      >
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
