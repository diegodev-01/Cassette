import {
  TAPE_FORMAT_IDS,
  canChangeFormat,
  sideCapacitySeconds,
  type TapeFormat,
} from "../domain/tape";
import { formatBlockedMessage } from "../lib/tapeMessages";
import type { Track } from "../types/track";

interface FormatSelectorProps {
  format: TapeFormat;
  sideA: readonly Track[];
  /** Tracks on Side B. A format that Side B would not fit is blocked too. */
  sideB?: readonly Track[];
  onChange: (format: TapeFormat) => void;
}

export function FormatSelector({ format, sideA, sideB = [], onChange }: FormatSelectorProps) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-mono text-sm text-stone-400">Tape format</legend>
      <div className="flex flex-wrap gap-3">
        {TAPE_FORMAT_IDS.map((id) => {
          const blocked = !canChangeFormat(id, sideA, sideB);
          const hintId = `format-hint-${id}`;
          return (
            <div key={id} className="flex flex-col gap-1">
              <label
                className={`flex items-center gap-2 rounded border px-3 py-1 font-mono text-sm ${
                  blocked
                    ? "cursor-not-allowed border-stone-700 text-stone-500"
                    : "cursor-pointer border-stone-600 text-stone-100 has-[:checked]:border-amber-400 has-[:checked]:text-amber-300"
                }`}
              >
                <input
                  type="radio"
                  name="tape-format"
                  value={id}
                  checked={format === id}
                  disabled={blocked}
                  aria-describedby={blocked ? hintId : undefined}
                  onChange={() => onChange(id)}
                />
                {id} · {sideCapacitySeconds(id) / 60} min/side
              </label>
              {blocked && (
                <p id={hintId} className="font-mono text-xs text-red-400">
                  {formatBlockedMessage(id, sideA, sideB)}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}
