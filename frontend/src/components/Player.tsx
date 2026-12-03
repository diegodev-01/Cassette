import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { formatClock } from "../lib/format";
import type { PlayerEngine } from "../player/engine";
import type { PlayerDeps, ScrubDirection } from "../player/types";
import { usePlayer } from "../player/usePlayer";
import { useOnlineStatus } from "../player/useOnlineStatus";
import type { Track } from "../types/track";
import { TapeEq } from "./TapeEq";

export const OFFLINE_MESSAGE = "Playback needs a connection — your tapes and labels are still here.";
export const PREVIEW_LABEL = "30s preview";

interface PlayerProps {
  /** The tracks to play, in order (the current side). */
  tracks: readonly Track[];
  /** Browser objects. Tests pass fakes. */
  deps?: PlayerDeps;
}

const BUTTON =
  "rounded border border-stone-600 px-3 py-2 font-mono text-sm text-stone-200 hover:border-amber-400 hover:text-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 aria-pressed:border-amber-400 aria-pressed:bg-stone-700 aria-pressed:text-amber-300 disabled:cursor-not-allowed disabled:border-stone-700 disabled:text-stone-600";

const HOLD_KEYS = new Set([" ", "Enter"]);

interface ScrubButtonProps {
  engine: PlayerEngine;
  direction: ScrubDirection;
  label: string;
  glyph: string;
  active: boolean;
  disabled: boolean;
}

/**
 * Rewind and fast-forward work by holding the button: a pointer press, or Space or Enter held on
 * the focused button. A click with no pointer or key behind it (an assistive technology
 * activating the button) moves one step.
 */
function ScrubButton({ engine, direction, label, glyph, active, disabled }: ScrubButtonProps) {
  const keyHeld = useRef(false);

  const stop = () => {
    keyHeld.current = false;
    engine.stopScrub();
  };

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button > 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    engine.startScrub(direction);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!HOLD_KEYS.has(event.key)) return;
    event.preventDefault();
    // Holding the key repeats keydown. Only the first one starts the scrub.
    if (keyHeld.current) return;
    keyHeld.current = true;
    engine.startScrub(direction);
  };

  const onKeyUp = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!HOLD_KEYS.has(event.key)) return;
    event.preventDefault();
    stop();
  };

  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={active}
      aria-describedby="scrub-hint"
      onPointerDown={onPointerDown}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={stop}
      onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => {
        if (event.detail !== 0 || keyHeld.current) return;
        engine.startScrub(direction);
        engine.stopScrub();
      }}
      className={`${BUTTON} touch-none select-none`}
    >
      <span aria-hidden="true">{glyph}</span>
      <span className="sr-only">{label}</span>
    </button>
  );
}

export function Player({ tracks, deps }: PlayerProps) {
  const { engine, state } = usePlayer(tracks, deps);
  const online = useOnlineStatus();

  const hasTracks = state.queueLength > 0;
  const running = state.status === "playing" || state.status === "loading";
  const canScrub = state.status === "playing" || state.status === "paused";
  const sideShare = state.sideLength > 0 ? Math.min(1, state.sideElapsed / state.sideLength) : 0;

  return (
    <section aria-labelledby="player-heading" className="flex flex-col gap-3">
      <h2 id="player-heading" className="font-mono text-lg font-bold text-amber-400">
        Player
      </h2>

      {state.track ? (
        <div className="flex flex-col gap-1 font-mono">
          <p className="truncate font-bold text-stone-100">{state.track.title}</p>
          <p className="truncate text-sm text-stone-400">{state.track.artist}</p>
          <p className="flex flex-wrap items-center gap-2 text-xs text-stone-500">
            <span className="rounded bg-stone-700 px-1 py-0.5 text-amber-300">
              {state.track.source_badge}
            </span>
            {state.isPreview && <span className="text-stone-300">{PREVIEW_LABEL}</span>}
            <span>
              Track {state.trackIndex + 1} of {state.queueLength}
            </span>
          </p>
          <p className="text-sm text-stone-300">
            <span className="sr-only">Time </span>
            {formatClock(state.currentTime)} / {formatClock(state.playableLength)}
          </p>
        </div>
      ) : (
        <p className="font-mono text-sm text-stone-500">Add a track to Side A to play it.</p>
      )}

      <div className="flex flex-col gap-1 font-mono text-xs text-stone-400">
        <div
          role="progressbar"
          aria-label="Side progress"
          aria-valuemin={0}
          aria-valuemax={Math.round(state.sideLength)}
          aria-valuenow={Math.round(Math.min(state.sideElapsed, state.sideLength))}
          aria-valuetext={`${formatClock(state.sideElapsed)} of ${formatClock(state.sideLength)}`}
          className="h-2 w-full overflow-hidden rounded bg-stone-700"
        >
          <div className="h-full bg-amber-500" style={{ width: `${sideShare * 100}%` }} />
        </div>
        <span aria-hidden="true">
          Side {formatClock(state.sideElapsed)} / {formatClock(state.sideLength)}
        </span>
      </div>

      <div role="group" aria-label="Transport" className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!state.canPrevious}
          onClick={() => engine.previous()}
          className={BUTTON}
        >
          <span aria-hidden="true">⏮</span>
          <span className="sr-only">Previous track</span>
        </button>
        <ScrubButton
          engine={engine}
          direction="rewind"
          label="Rewind"
          glyph="⏪"
          active={state.scrubbing === "rewind"}
          disabled={!canScrub}
        />
        <button
          type="button"
          disabled={!hasTracks || !online}
          aria-pressed={running}
          aria-describedby={online ? undefined : "player-offline"}
          onClick={() => engine.play()}
          className={BUTTON}
        >
          <span aria-hidden="true">▶</span>
          <span className="sr-only">Play</span>
        </button>
        <button
          type="button"
          disabled={!running}
          aria-pressed={state.status === "paused"}
          onClick={() => engine.pause()}
          className={BUTTON}
        >
          <span aria-hidden="true">⏸</span>
          <span className="sr-only">Pause</span>
        </button>
        <ScrubButton
          engine={engine}
          direction="forward"
          label="Fast-forward"
          glyph="⏩"
          active={state.scrubbing === "forward"}
          disabled={!canScrub}
        />
        <button
          type="button"
          disabled={!state.canNext}
          onClick={() => engine.next()}
          className={BUTTON}
        >
          <span aria-hidden="true">⏭</span>
          <span className="sr-only">Next track</span>
        </button>
      </div>
      <p id="scrub-hint" className="sr-only">
        Press and hold to scrub through the track.
      </p>

      <TapeEq engine={engine} running={state.status === "playing"} />

      <label className="flex w-fit cursor-pointer items-center gap-2 font-mono text-sm text-stone-300">
        <input
          type="checkbox"
          checked={state.hiss}
          onChange={(event) => engine.setHiss(event.target.checked)}
        />
        Analog hiss
      </label>

      <div role="status" aria-label="Connection" className="font-mono text-sm text-stone-400">
        {!online && <p id="player-offline">{OFFLINE_MESSAGE}</p>}
      </div>
      <div
        role="status"
        aria-label="Player notices"
        aria-live="polite"
        aria-atomic="false"
        className="font-mono text-sm text-amber-300">
        {state.notices.map((notice) => (
          <p key={notice.id}>{notice.text}</p>
        ))}
      </div>
    </section>
  );
}
