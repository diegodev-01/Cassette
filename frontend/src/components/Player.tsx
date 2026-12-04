import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { TapeDesign } from "../domain/design";
import type { TapeFormat } from "../domain/tape";
import { deckReadout } from "../lib/deckDisplay";
import { formatClock } from "../lib/format";
import type { PlayerEngine, ScrubToken } from "../player/engine";
import type { PlayerDeps, ScrubDirection } from "../player/types";
import { usePlayer, type UsePlayerResult } from "../player/usePlayer";
import { useOnlineStatus } from "../player/useOnlineStatus";
import type { Track } from "../types/track";
import { useToast } from "./ui/Toast";
import { ForwardIcon, NextIcon, PauseIcon, PlayIcon, PreviousIcon, RewindIcon } from "./icons";
import { DeckDisplay } from "./deck/DeckDisplay";
import { DeckLeds } from "./deck/DeckLeds";
import { TapeEq } from "./TapeEq";
import { TapePreview } from "./TapePreview";

export const OFFLINE_MESSAGE = "Playback needs a connection — your tapes and labels are still here.";
export const PREVIEW_LABEL = "30s preview";

interface PlayerBaseProps {
  /** Shell and sticker of the cassette that shows the reels. */
  design: TapeDesign;
  /** The tape format, shown on the display. `---` without it. */
  format?: TapeFormat;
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

/** Transport keys (see `.deck-key` in styles/deck.css). */
const KEY = "deck-key";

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
      className={`${KEY} touch-none select-none`}
    >
      {icon}
      <span className="sr-only">{label}</span>
    </button>
  );
}

const NO_TRACKS: readonly Track[] = [];

export function Player(props: PlayerProps) {
  if (props.player) {
    return (
      <PlayerView
        design={props.design}
        format={props.format}
        player={props.player}
        compact={props.compact}
      />
    );
  }
  return <OwnedPlayer {...props} />;
}

function OwnedPlayer({
  sideA,
  sideB = NO_TRACKS,
  design,
  format,
  compact,
  deps,
}: PlayerBaseProps & { sideA: readonly Track[]; sideB?: readonly Track[]; deps?: PlayerDeps }) {
  const player = usePlayer(sideA, sideB, deps);
  return <PlayerView design={design} format={format} player={player} compact={compact} />;
}

function PlayerView({
  design,
  format,
  player,
  compact = false,
}: PlayerBaseProps & { player: UsePlayerResult }) {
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
  const toggleState = running ? "playing" : state.status === "paused" ? "paused" : "stopped";
  const sideShare = state.sideLength > 0 ? Math.min(1, state.sideElapsed / state.sideLength) : 0;
  const readout = deckReadout(state, format, online);

  return (
    <section
      aria-labelledby="player-heading"
      data-compact={compact ? "true" : undefined}
      className="deck tex-brushed"
    >
      <h2 id="player-heading" className="sr-only">
        Player
      </h2>

      {/* The faceplate: screws, engraving and LEDs. Decoration only. */}
      {(["tl", "tr", "bl", "br"] as const).map((pos) => (
        <span key={pos} aria-hidden="true" className="deck-screw" data-pos={pos} />
      ))}
      <div aria-hidden="true" className="deck-strip">
        <span className="deck-engraving">CASSETTE DECK</span>
        <DeckLeds running={running} side={state.side} offline={!online} />
      </div>

      <div className="deck-bay">
        <DeckDisplay readout={readout} />

        <div className={compact ? "flex items-start gap-3" : "contents"}>
          <div className="deck-window">
            <TapePreview design={design} engine={engine} compact={compact} />
          </div>

          <div className={compact ? "flex min-w-0 flex-1 flex-col gap-2" : "contents"}>
            <div className="flex flex-wrap items-center gap-3 font-mono">
              <p className="font-display text-base text-accent">{`Side ${state.side}`}</p>
              <button
                type="button"
                aria-disabled={!state.hasSideB}
                onClick={() => {
                  if (state.hasSideB) engine.flip();
                }}
                className="ui-button ui-button-sm"
              >
                {state.hasSideB ? `Flip to Side ${state.side === "A" ? "B" : "A"}` : "No Side B"}
              </button>
            </div>

            {state.track ? (
              <div className="flex flex-col gap-1 font-mono">
                <p className="truncate font-bold text-ink">{state.track.title}</p>
                <p className="truncate text-sm text-ink-muted">{state.track.artist}</p>
                <p className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                  <span className="ui-chip ui-chip-source">{state.track.source_badge}</span>
                  {state.isPreview && <span className="text-ink-soft">{PREVIEW_LABEL}</span>}
                  <span>
                    Track {state.trackIndex + 1} of {state.queueLength}
                  </span>
                </p>
                <p className="text-sm text-ink-soft">
                  <span className="sr-only">Time </span>
                  {formatClock(state.currentTime)} / {formatClock(state.playableLength)}
                </p>
              </div>
            ) : (
              <p className="font-mono text-sm text-ink-muted">Add a track to Side A to play it.</p>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-1 font-mono text-xs text-ink-muted">
          <div
            role="progressbar"
            aria-label="Side progress"
            aria-valuemin={0}
            aria-valuemax={Math.round(state.sideLength)}
            aria-valuenow={Math.round(Math.min(state.sideElapsed, state.sideLength))}
            aria-valuetext={`${formatClock(state.sideElapsed)} of ${formatClock(state.sideLength)}`}
            className="ui-meter h-2 w-full"
          >
            <div className="ui-meter-fill" style={{ width: `${sideShare * 100}%` }} />
          </div>
          <span aria-hidden="true">
            Side {formatClock(state.sideElapsed)} / {formatClock(state.sideLength)}
          </span>
        </div>

        <div role="group" aria-label="Transport" className="deck-keywell">
          <button
            type="button"
            disabled={!state.canPrevious}
            onClick={() => engine.previous()}
            className={KEY}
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
          {/*
            One key for Play and Pause. Its name changes with what a press does, so it carries no
            `aria-pressed` (a toggle uses a changing name or `aria-pressed`, never both). The
            latched look is `data-state`. Pause stays available while running, even offline.
          */}
          <button
            type="button"
            disabled={!running && (!hasTracks || !online)}
            aria-describedby={running || online ? undefined : "player-offline"}
            data-state={toggleState}
            onClick={() => (running ? engine.pause() : engine.play())}
            className={KEY}
            data-wide="true"
          >
            {running ? <PauseIcon /> : <PlayIcon />}
            <span className="sr-only">{running ? "Pause" : "Play"}</span>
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
            className={KEY}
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

        <label className="flex w-fit cursor-pointer items-center gap-2 font-mono text-sm text-ink-soft">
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
          className="font-mono text-sm text-ink-muted"
        >
          {!online && <p id="player-offline">{OFFLINE_MESSAGE}</p>}
        </div>
        {!toast && (
          <div
            role="status"
            aria-label="Player notices"
            aria-live="polite"
            aria-atomic="false"
            className="font-mono text-sm text-accent"
          >
            {state.notices.map((notice) => (
              <p key={notice.id}>{notice.text}</p>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
