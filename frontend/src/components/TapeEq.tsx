import { useEffect, useRef } from "react";
import { useDocumentVisible } from "../hooks/useDocumentVisible";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { EQ_BIN_COUNT } from "../player/effects";
import type { PlayerEngine } from "../player/engine";

export const EQ_BAR_COUNT = 12;
export const EQ_REST_LEVEL = 0.08;
/** The static meter shown with reduced motion. */
export const EQ_STATIC_LEVELS: readonly number[] = [0.5, 0.6, 0.45, 0.55, 0.4, 0.5, 0.35, 0.45, 0.3, 0.4, 0.25, 0.3];

interface TapeEqProps {
  engine: PlayerEngine;
  /** The player is playing. The loop runs only then. */
  running: boolean;
  /** A short meter with its caption beside it, for the telemetry column of the deck. */
  compact?: boolean;
}

/** Average of the frequency bins that belong to bar `index`, from 0 to 1. */
export function barLevel(bins: ArrayLike<number>, index: number): number {
  const start = Math.floor((index * bins.length) / EQ_BAR_COUNT);
  const end = Math.max(start + 1, Math.floor(((index + 1) * bins.length) / EQ_BAR_COUNT));
  let sum = 0;
  for (let i = start; i < end; i += 1) sum += bins[i];
  return sum / (end - start) / 255;
}

/** Bar levels from a clock, for when there is no signal to read. */
export function clockLevel(timeMs: number, index: number): number {
  const slow = (1 + Math.sin(timeMs / 260 + index * 0.9)) / 2;
  const fast = (1 + Math.sin(timeMs / 110 + index * 1.7)) / 2;
  return 0.15 + slow * 0.4 + fast * 0.25;
}

const height = (level: number) => `${Math.round(Math.max(EQ_REST_LEVEL, Math.min(1, level)) * 100)}%`;

/**
 * A row of bars that moves while the tape plays. It is decoration and says so. It reads the
 * music analyser when the track plays in CORS mode, and the hiss analyser or a clock otherwise.
 * The frame loop writes to the bars through refs, never through React state, and it stops when
 * the player is not playing or the tab is hidden. With reduced motion the bars are a static meter.
 */
export function TapeEq({ engine, running, compact = false }: TapeEqProps) {
  const reduced = useReducedMotion();
  const visible = useDocumentVisible();
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  const animate = running && visible && !reduced;

  useEffect(() => {
    const paint = (level: (index: number) => number) => {
      bars.current.forEach((bar, index) => {
        if (bar) bar.style.height = height(level(index));
      });
    };

    if (reduced) {
      paint((index) => EQ_STATIC_LEVELS[index]);
      return;
    }
    if (!animate) {
      paint(() => EQ_REST_LEVEL);
      return;
    }

    const bins = new Uint8Array(EQ_BIN_COUNT);
    let frame = 0;
    const draw = (time: number) => {
      const hasSignal = engine.getSpectrum(bins);
      paint((index) => (hasSignal ? barLevel(bins, index) : clockLevel(time, index)));
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [animate, reduced, engine]);

  return (
    <div className={compact ? "flex items-center gap-2" : "flex flex-col gap-1"}>
      <div
        aria-hidden="true"
        data-testid="eq"
        data-static={reduced ? "true" : "false"}
        className={`ui-well flex items-end gap-1 p-1 ${compact ? "h-6 min-w-0 flex-1" : "h-10"}`}
      >
        {Array.from({ length: EQ_BAR_COUNT }, (_, index) => (
          <span
            key={index}
            ref={(element) => {
              bars.current[index] = element;
            }}
            className="w-full rounded-sm bg-accent"
            style={{ height: height(reduced ? EQ_STATIC_LEVELS[index] : EQ_REST_LEVEL) }}
          />
        ))}
      </div>
      <p className="shrink-0 font-mono text-xs text-ink-muted">Decorative meter</p>
    </div>
  );
}
