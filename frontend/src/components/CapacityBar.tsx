import {
  remainingSeconds,
  sideCapacitySeconds,
  usedSeconds,
  type TapeFormat,
} from "../domain/tape";
import { formatClock } from "../lib/format";
import type { Track } from "../types/track";

interface CapacityBarProps {
  format: TapeFormat;
  /** The tracks of the side the bar measures. */
  tracks: readonly Track[];
  /** Name of the side, for the accessible label. */
  label?: string;
}

export function CapacityBar({ format, tracks, label = "Side A" }: CapacityBarProps) {
  const used = usedSeconds(tracks);
  const total = sideCapacitySeconds(format);
  const percent = Math.min(100, Math.floor((used / total) * 100));

  return (
    <div className="flex flex-col gap-1 font-mono text-sm">
      <div className="flex justify-between text-stone-300">
        <span>
          {formatClock(used)} / {formatClock(total)}
        </span>
        <span>{formatClock(remainingSeconds(format, tracks))} left</span>
      </div>
      <div
        role="progressbar"
        aria-label={`${label} capacity`}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={Math.min(used, total)}
        aria-valuetext={`${formatClock(used)} of ${formatClock(total)} used`}
        className="h-3 overflow-hidden rounded bg-stone-700"
      >
        <div className="h-full bg-amber-500" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}
