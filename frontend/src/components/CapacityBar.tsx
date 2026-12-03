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
  sideA: readonly Track[];
}

export function CapacityBar({ format, sideA }: CapacityBarProps) {
  const used = usedSeconds(sideA);
  const total = sideCapacitySeconds(format);
  const percent = Math.min(100, Math.round((used / total) * 100));

  return (
    <div className="flex flex-col gap-1 font-mono text-sm">
      <div className="flex justify-between text-stone-300">
        <span>
          {formatClock(used)} / {formatClock(total)}
        </span>
        <span>{formatClock(remainingSeconds(format, sideA))} left</span>
      </div>
      <div
        role="progressbar"
        aria-label="Side A capacity"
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
