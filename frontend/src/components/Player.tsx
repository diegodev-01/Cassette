import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { TapeDesign } from "../domain/design";
import { formatClock } from "../lib/format";
import type { PlayerEngine, ScrubToken } from "../player/engine";
import type { PlayerDeps, ScrubDirection } from "../player/types";
import { usePlayer, type UsePlayerResult } from "../player/usePlayer";
import { useOnlineStatus } from "../player/useOnlineStatus";
import type { Track } from "../types/track";
import { useToast } from "./ui/Toast";
import { ForwardIcon, NextIcon, PauseIcon, PlayIcon, PreviousIcon, RewindIcon } from "./icons";
import { TapeEq } from "./TapeEq";
import { TapePreview } from "./TapePreview";

export const OFFLINE_MESSAGE = "Playback needs a connection — your tapes and labels are still here.";
export const PREVIEW_LABEL = "30s preview";

interface PlayerBaseProps {
  /** Shell and sticker of the cassette that shows the reels. */
  design: TapeDesign;
  /**
   * A smaller cassette beside the track info, and no equalizer: the Deck on tablet and mobile.
   * Every control stays.
   */
  compact?: boolean;
}

/**
 * Either an engine owned by someone else (`player`, for example the app, which shares it with the
 * Side B list), or the tracks of both sides for the component to play with its own engine.
 */
type PlayerProps = PlayerBaseProps &
  (
    | { player: UsePlayerResult }
    | {
        player?: undefined;
        sideA: readonly Track[];
        /** Empty when the tape has no Side B. */
        sideB?: readonly Track[];
        /** Browser objects. Tests pass fakes. */
        deps?: PlayerDeps;
      }
  );

const BUTTON =
  "inline-flex h-11 min-w-11 items-center justify-center rounded-lg border border-stone-600 bg-stone-900 px-3 font-mono text-sm text-stone-200 hover:border-amber-400 hover:text-amber-300 aria-pressed:border-amber-400 aria-pressed:bg-stone-700 aria-pressed:text-amber-300 disabled:cursor-not-allowed disabled:border-stone-700 disabled:text-stone-500";

const PLAY_BUTTON =
  "inline-flex h-11 w-16 items-center justify-center rounded-lg border border-amber-400 bg-amber-400 font-mono text-stone-950 hover:bg-amber-300 aria-pressed:bg-amber-200 disabled:cursor-not-allowed disabled:border-stone-700 disabled:bg-stone-800 disabled:text-stone-500";

const HOLD_KEYS = new Set([" ", "Enter"]);

interface ScrubButtonProps {
  engine: PlayerEngine;
  direction: ScrubDirection;
  label: string;
  icon: ReactNode;
  active: boolean;
  disabled: boolean;
}

/**
 * Rewind and fast-forward work by holding the button: a pointer press, or Space or Enter held on
 * the focused button. A click with no pointer or key behind it (an assistive technology
 * activating the button) moves one step.
 */
function ScrubButton({ engine, direction, label, icon, active, disabled }: ScrubButtonProps) {
  const keyHeld = useRef(false);
  /** The scrub this button started and has not stopped. Shared scrub state belongs to the engine. */
  const scrub = useRef<ScrubToken | null>(null);

  const start = () => {
    scrub.current = engine.startScrub(direction);
  };

  // Stops only this button's own scrub. Pressing another scrub button blurs this one after that
  // button has started its scrub, and that scrub must keep running.
  const stop = () => {
    keyHeld.current = false;
    const token = scrub.current;
    scrub.current = null;
    if (token !== null) engine.stopScrub(token);
  };

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button > 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    start();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!HOLD_KEYS.has(event.key)) return;
    event.preventDefault();
    // Holding the key repeats keydown. Only the first one starts the scrub.
    if (keyHeld.current) return;
    keyHeld.current = true;
    start();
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
        start();
        stop();
      }}
      className={`${BUTTON} touch-none select-none`}
    >
      {icon}
      <span className="sr-only">{label}</span>
    </button>
  );
}

const NO_TRACKS: readonly Track[] = [];

export function Player(props: PlayerProps) {
  if (props.player) {
    return <PlayerView design={props.design} player={props.player} compact={props.compact} />;
  }
  return <OwnedPlayer {...props} />;
}

function OwnedPlayer({
  sideA,
  sideB = NO_TRACKS,
  design,
  compact,
  deps,
}: PlayerBaseProps & { sideA: readonly Track[]; sideB?: readonly Track[]; deps?: PlayerDeps }) {
  const player = usePlayer(sideA, sideB, deps);
  return <PlayerView design={design} player={player} compact={compact} />;
}

function PlayerView({ design, player, compact = false }: PlayerBaseProps & { player: UsePlayerResult }) {
  const { engine, state } = player;
  const online = useOnlineStatus();

  // Inside the app, notices go to the one toast region. On its own, the player shows them itself.
  const toast = useToast();
  const announced = useRef(new Set<number>());
  useEffect(() => {
    if (!toast) return;
    for (const notice of state.notices) {
      if (announced.current.has(notice.id)) continue;
      announced.current.add(notice.id);
      toast.notify(notice.text);
    }
  }, [toast, state.notices]);

  const hasTracks = state.queueLength > 0;
  const running = state.status === "playing" || state.status === "loading";
  const canScrub = state.status === "playing" || state.status === "paused";
  const sideShare = state.sideLength > 0 ? Math.min(1, state.sideElapsed / state.sideLength) : 0;

  return (
    <section aria-labelledby="player-heading" className="flex flex-col gap-3">
      <h2 id="player-heading" className="sr-only">
        Player
      </h2>

      <div className={compact ? "flex items-start gap-3" : "contents"}>
        <TapePreview design={design} engine={engine} compact={compact} />

        <div className={compact ? "flex min-w-0 flex-1 flex-col gap-2" : "contents"}>
          <div className="flex flex-wrap items-center gap-3 font-mono">
            <p className="text-sm font-bold text-amber-300">{`Side ${state.side}`}</p>
            <button
              type="button"
              aria-disabled={!state.hasSideB}
              onClick={() => {
                if (state.hasSideB) engine.flip();
              }}
              className={`${BUTTON} aria-disabled:cursor-not-allowed aria-disabled:border-stone-700 aria-disabled:text-stone-400`}
            >
              {state.hasSideB ? `Flip to Side ${state.side === "A" ? "B" : "A"}` : "No Side B"}
            </button>
          </div>

          {state.track ? (
            <div className="flex flex-col gap-1 font-mono">
              <p className="truncate font-bold text-stone-100">{state.track.title}</p>
              <p className="truncate text-sm text-stone-400">{state.track.artist}</p>
              <p className="flex flex-wrap items-center gap-2 text-xs text-stone-400">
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
            <p className="font-mono text-sm text-stone-400">Add a track to Side A to play it.</p>
          )}
        </div>
      </div>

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
          <PreviousIcon />
          <span className="sr-only">Previous track</span>
        </button>
        <ScrubButton
          engine={engine}
          direction="rewind"
          label="Rewind"
          icon={<RewindIcon />}
          active={state.scrubbing === "rewind"}
          disabled={!canScrub}
        />
        <button
          type="button"
          disabled={!hasTracks || !online}
          aria-pressed={running}
          aria-describedby={online ? undefined : "player-offline"}
          onClick={() => engine.play()}
          className={PLAY_BUTTON}
        >
          <PlayIcon />
          <span className="sr-only">Play</span>
        </button>
        <button
          type="button"
          disabled={!running}
          aria-pressed={state.status === "paused"}
          onClick={() => engine.pause()}
          className={BUTTON}
        >
          <PauseIcon />
          <span className="sr-only">Pause</span>
        </button>
        <ScrubButton
          engine={engine}
          direction="forward"
          label="Fast-forward"
          icon={<ForwardIcon />}
          active={state.scrubbing === "forward"}
          disabled={!canScrub}
        />
        <button
          type="button"
          disabled={!state.canNext}
          onClick={() => engine.next()}
          className={BUTTON}
        >
          <NextIcon />
          <span className="sr-only">Next track</span>
        </button>
      </div>
      <p id="scrub-hint" className="sr-only">
        Press and hold to scrub through the track.
      </p>

      {!compact && (
        <div className="hidden sm:block">
          <TapeEq engine={engine} running={state.status === "playing"} />
        </div>
      )}

      <label className="flex w-fit cursor-pointer items-center gap-2 font-mono text-sm text-stone-300">
        <input
          type="checkbox"
          checked={state.hiss}
          onChange={(event) => engine.setHiss(event.target.checked)}
        />
        Analog hiss
      </label>

      {/* In the app, the toast region announces going offline. The text stays as the reason Play is off. */}
      <div
        role={toast ? undefined : "status"}
        aria-label={toast ? undefined : "Connection"}
        className="font-mono text-sm text-stone-400"
      >
        {!online && <p id="player-offline">{OFFLINE_MESSAGE}</p>}
      </div>
      {!toast && (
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
      )}
    </section>
  );
}
