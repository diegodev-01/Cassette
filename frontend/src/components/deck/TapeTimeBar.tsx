import { formatClock } from "../../lib/format";
import type { PlayerState } from "../../player/types";

interface TapeTimeBarProps {
  side: PlayerState["side"];
  /** Seconds played on the side, and the playable length of the side. */
  elapsed: number;
  length: number;
}

/**
 * The tape time bar: a thin strip (6px) along the bottom edge of the tape window, with the
 * side's elapsed time at the left end and the time left at the right end, in VFD digits. It is
 * the progress display of the deck, also with reduced motion (the reels stay still then).
 *
 * The strip is a `progressbar`. It is not a live region, so a tick of the clock is not
 * announced. The digits are decoration (`aria-hidden`): the value text says the same, and the
 * deck's summary carries it too.
 */
export function TapeTimeBar({ side, elapsed, length }: TapeTimeBarProps) {
  const played = Math.min(elapsed, length);
  const share = length > 0 ? played / length : 0;
  const left = Math.max(0, length - played);
  return (
    <div className="deck-timebar">
      <span aria-hidden="true" className="deck-timebar-count" data-vfd="bar-elapsed">
        {formatClock(played)}
      </span>
      <div
        role="progressbar"
        aria-label="Side progress"
        aria-valuemin={0}
        aria-valuemax={Math.round(length)}
        aria-valuenow={Math.round(played)}
        aria-valuetext={`${formatClock(played)} of ${formatClock(length)}, Side ${side}`}
        className="deck-timebar-track"
      >
        <div className="deck-timebar-fill" style={{ width: `${share * 100}%` }} />
      </div>
      <span aria-hidden="true" className="deck-timebar-count" data-align="end" data-vfd="bar-remaining">
        {`-${formatClock(left)}`}
      </span>
    </div>
  );
}
