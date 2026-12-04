import { deckSummary, type DeckReadout } from "../../lib/deckDisplay";

interface DeckDisplayProps {
  readout: DeckReadout;
}

interface CellProps {
  caption: string;
  value: string;
  /** The unlit segments behind the value, as the VFD shows them. Same length as the value. */
  ghost: string;
  wide?: boolean;
}

function Cell({ caption, value, ghost, wide }: CellProps) {
  return (
    <span className="vfd-cell" data-wide={wide ? "true" : undefined}>
      <span className="vfd-caption">{caption}</span>
      <span className="vfd-value" data-ghost={ghost}>
        {value}
      </span>
    </span>
  );
}

/**
 * The VFD of the deck: side, track number, elapsed and remaining time, tape format and status in
 * cyan-green phosphor with a static glow. The glass is visual only (`aria-hidden`). The same
 * information is in an `sr-only` sentence that is not a live region, so the time ticking every
 * second is never announced. Live announcements stay with the toast region and the player notices.
 */
export function DeckDisplay({ readout }: DeckDisplayProps) {
  return (
    <div className="deck-vfd" data-status={readout.status}>
      <div aria-hidden="true" className="vfd-glass">
        <Cell caption="SIDE" value={readout.side} ghost="8" />
        <Cell caption="TRK" value={readout.track} ghost="88" />
        <Cell caption="ELAPSED" value={readout.elapsed} ghost="88:88" />
        <Cell caption="REMAIN" value={readout.remaining} ghost="-88:88" />
        <Cell caption="TAPE" value={readout.format} ghost="C-88" />
        <Cell caption="MODE" value={readout.status} ghost="OFFLINE" wide />
      </div>
      <p data-testid="deck-summary" className="sr-only">
        {deckSummary(readout)}
      </p>
    </div>
  );
}
