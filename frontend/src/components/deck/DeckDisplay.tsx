import { deckSummary, type DeckInfo, type DeckReadout } from "../../lib/deckDisplay";
import { Led } from "./DeckLeds";

export const PREVIEW_LABEL = "30s preview";

interface DeckDisplayProps {
  readout: DeckReadout;
  /** The track and the side time. Without it the display shows the numbers only. */
  info?: DeckInfo;
  /**
   * `panel`: the telemetry column (desktop). `line`: one compact line, `track · side · time`
   * (below `lg`). Both have the same `sr-only` summary, and only one is ever in the page.
   */
  variant?: "panel" | "line";
}

interface TimesProps {
  caption: string;
  elapsed: string;
  remaining: string;
  /** Hooks for tests: `track` or `side`. */
  scope: "track" | "side";
}

/** A caption and the elapsed and remaining time, in phosphor with the unlit segments behind. */
function Times({ caption, elapsed, remaining, scope }: TimesProps) {
  return (
    <p className="vfd-times">
      <span className="vfd-caption">{caption}</span>
      <span className="vfd-value" data-ghost="88:88" data-vfd={`${scope}-elapsed`}>
        {elapsed}
      </span>
      <span className="vfd-value" data-ghost="-88:88" data-vfd={`${scope}-remaining`}>
        {remaining}
      </span>
    </p>
  );
}

/**
 * The VFD of the deck, in cyan-green phosphor with a static glow. On desktop it is a telemetry
 * column: the side on the deck as a lit A/B LED pair, the tape format and the status, the title
 * and artist (cut with an ellipsis, never wrapped, so a long name cannot grow the module), the
 * source badge, "30s preview" for a preview, track N of M, and the track and side times. Below
 * `lg` it is one line: track, side and time.
 *
 * The glass is visual only (`aria-hidden`). The same information, with the full title and
 * artist, is in one `sr-only` sentence that is not a live region, so the time ticking every
 * second is never announced. Live announcements stay with the toast region and the player notices.
 */
export function DeckDisplay({ readout, info, variant = "panel" }: DeckDisplayProps) {
  const summary = (
    <p data-testid="deck-summary" className="sr-only">
      {deckSummary(readout, info)}
    </p>
  );

  if (variant === "line") {
    const count = info && info.trackCount > 0 ? `/${String(info.trackCount).padStart(2, "0")}` : "";
    return (
      <div className="deck-vfd deck-vfd-line" data-status={readout.status}>
        <div aria-hidden="true" className="vfd-glass vfd-line">
          <span className="vfd-value vfd-line-text" data-vfd="line">
            {`TRK ${readout.track}${count} · SIDE ${readout.side} · ${readout.elapsed} ${readout.remaining}`}
          </span>
          <span className="vfd-value vfd-line-status">{readout.status}</span>
        </div>
        {summary}
      </div>
    );
  }

  return (
    <div className="deck-vfd deck-telemetry" data-status={readout.status}>
      <div aria-hidden="true" className="vfd-glass vfd-panel" data-side={readout.side}>
        <div className="vfd-head">
          <span className="vfd-sides">
            <Led label="A" lit={readout.side === "A"} />
            <Led label="B" lit={readout.side === "B"} />
          </span>
          <span className="vfd-caption vfd-tape">{readout.format}</span>
          <span className="vfd-value vfd-status" data-ghost="OFFLINE" data-vfd="status">
            {readout.status}
          </span>
        </div>
        {info && (
          <>
            <p className="vfd-title" title={info.title || undefined}>
              {info.title}
            </p>
            <p className="vfd-artist" title={info.artist || undefined}>
              {info.artist}
            </p>
            {info.title !== "" && (
              <p className="vfd-meta">
                <span className="vfd-tag">{info.badge}</span>
                {info.preview && <span>{PREVIEW_LABEL}</span>}
                <span>{`Track ${Number(readout.track)} of ${info.trackCount}`}</span>
              </p>
            )}
          </>
        )}
        <Times caption="TRK" elapsed={readout.elapsed} remaining={readout.remaining} scope="track" />
        {info && (
          <Times caption="SIDE" elapsed={info.sideElapsed} remaining={info.sideRemaining} scope="side" />
        )}
      </div>
      {summary}
    </div>
  );
}
