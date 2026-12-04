import { useSyncExternalStore } from "react";
import type { TapeDesign } from "../domain/design";
import { INKS } from "../themes/ink";
import { SHELL_THEMES } from "../themes/shell";
import { TYPOGRAPHIES } from "../themes/typography";
import type { PlayerEngine } from "../player/engine";
import type { SideId } from "../player/types";
import { CassetteSvg } from "./cassette/CassetteSvg";

interface TapePreviewProps {
  design: TapeDesign;
  /** When given, the reels follow this player. */
  engine?: PlayerEngine;
  /** A small cassette for the compact Deck. */
  compact?: boolean;
}

/** The side on the deck, or `undefined` without a player. */
function useEngineSide(engine: PlayerEngine | undefined): SideId | undefined {
  return useSyncExternalStore(
    (listener) => (engine ? engine.subscribe(listener) : () => {}),
    () => engine?.getState().side,
    () => engine?.getState().side,
  );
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
  const side = useEngineSide(engine);

  return (
    <figure
      data-shell={design.shell}
      className={`flex flex-col gap-2 ${compact ? "w-32 shrink-0 sm:w-44" : ""}`}
    >
      <div aria-hidden="true" className="cassette-stage mx-auto w-full max-w-[15rem] sm:max-w-sm">
        <CassetteSvg design={design} engine={engine} compact={compact} side={side} />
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
