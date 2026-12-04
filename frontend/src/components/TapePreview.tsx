import { useSyncExternalStore } from "react";
import { useReducedMotion } from "../hooks/useReducedMotion";
import type { TapeDesign } from "../domain/design";
import { INKS } from "../themes/ink";
import { SHELL_THEMES } from "../themes/shell";
import { LABEL_TEMPLATE_THEMES } from "../themes/template";
import { TYPOGRAPHIES } from "../themes/typography";
import type { PlayerEngine } from "../player/engine";
import type { SideId } from "../player/types";
import { CassetteSvg } from "./cassette/CassetteSvg";
import { useCassetteFlip } from "./cassette/useCassetteFlip";

interface TapePreviewProps {
  design: TapeDesign;
  /** When given, the reels follow this player. */
  engine?: PlayerEngine;
  /** A small cassette for the compact Deck. */
  compact?: boolean;
  /**
   * The side to show when no player drives it: the label gets the marker and the note of that
   * side, and a change turns the cassette over. It only changes this drawing, never a player.
   * With an `engine`, the deck decides and this is ignored.
   */
  side?: SideId;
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
export function TapePreview({ design, engine, compact = false, side }: TapePreviewProps) {
  const theme = SHELL_THEMES[design.shell];
  const template = LABEL_TEMPLATE_THEMES[design.label_template];
  const sticker = design.center_sticker;
  const typography = TYPOGRAPHIES[sticker.typography];
  const ink = INKS[sticker.ink];
  const engineSide = useEngineSide(engine);
  const target = engineSide ?? side;
  const reduced = useReducedMotion();
  // The deck is already on `target`. The cassette follows it with a turn-over, and clicks halfway.
  const flip = useCassetteFlip(target, reduced, () => engine?.playClick("flip"));
  const { state } = flip;
  const shownNoteSide = state.phase === "flipping" ? state.from : target && state.side;
  const note = shownNoteSide ? design.side_notes[shownNoteSide === "A" ? "a" : "b"] : "";

  return (
    <figure
      data-shell={design.shell}
      className={`flex flex-col gap-2 ${compact ? "w-32 shrink-0 sm:w-44" : ""}`}
    >
      <div aria-hidden="true" className="cassette-stage mx-auto w-full max-w-[15rem] sm:max-w-sm">
        <div className="cassette-flip" data-side={flip.shown}>
          <div
            className="cassette-card"
            data-flip={flip.flipping ? "running" : "idle"}
            data-testid="cassette-card"
          >
            <div className="cassette-face">
              <CassetteSvg
                design={design}
                engine={engine}
                compact={compact}
                side={shownNoteSide}
              />
            </div>
            {state.phase === "flipping" && (
              <div className="cassette-face cassette-face-back">
                <CassetteSvg design={design} engine={engine} compact={compact} side={state.to} />
              </div>
            )}
          </div>
        </div>
      </div>
      <figcaption className="sr-only">
        Cassette preview, {theme.label} shell, {template.label} label.{" "}
        {sticker.text === ""
          ? "The center sticker is blank."
          : `Center sticker reads: ${sticker.text}, in ${typography.label} typography, ${ink.label} ink.`}
        {note !== "" && ` Side ${shownNoteSide} note reads: ${note}.`}
      </figcaption>
    </figure>
  );
}
