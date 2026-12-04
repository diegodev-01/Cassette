import {
  useEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import type { TapeDesign } from "../domain/design";
import type { TapeFormat } from "../domain/tape";
import { deckInfo, deckReadout } from "../lib/deckDisplay";
import type { PlayerEngine, ScrubToken } from "../player/engine";
import type { PlayerDeps, ScrubDirection } from "../player/types";
import { usePlayer, type UsePlayerResult } from "../player/usePlayer";
import { useOnlineStatus } from "../player/useOnlineStatus";
import type { Track } from "../types/track";
import { useToast } from "./ui/Toast";
import {
  ForwardIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  RewindIcon,
} from "./icons";
import { DeckDisplay, PREVIEW_LABEL } from "./deck/DeckDisplay";
import { TapeTimeBar } from "./deck/TapeTimeBar";
import { DeckLeds } from "./deck/DeckLeds";
import { TapeEq } from "./TapeEq";
import { TapePreview } from "./TapePreview";

export const OFFLINE_MESSAGE =
  "Playback needs a connection — your tapes and labels are still here.";
export { PREVIEW_LABEL };

interface PlayerBaseProps {
  /** Shell and sticker of the cassette that shows the reels. */
  design: TapeDesign;
  /** The tape format, shown on the display. `---` without it. */
  format?: TapeFormat;
  /**
   * The Deck below `lg` (tablet and mobile): a smaller cassette, one compact VFD line instead of
   * the telemetry column, and no equalizer. Every control stays.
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
function ScrubButton({
  engine,
  direction,
  label,
  icon,
  active,
  disabled,
}: ScrubButtonProps) {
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
}: PlayerBaseProps & {
  sideA: readonly Track[];
  sideB?: readonly Track[];
  deps?: PlayerDeps;
}) {
  const player = usePlayer(sideA, sideB, deps);
  return (
    <PlayerView
      design={design}
      format={format}
      player={player}
      compact={compact}
    />
  );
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
  const toggleState = running
    ? "playing"
    : state.status === "paused"
      ? "paused"
      : "stopped";
  const readout = deckReadout(state, format, online);
  const info = deckInfo(state);

  const flipButton = (
    <button
      type="button"
      aria-disabled={!state.hasSideB}
      onClick={() => {
        if (state.hasSideB) engine.flip();
      }}
      className="ui-button ui-button-sm shrink-0"
    >
      {state.hasSideB
        ? `Flip to Side ${state.side === "A" ? "B" : "A"}`
        : "No Side B"}
    </button>
  );

  const hissToggle = (
    <label className="flex w-fit cursor-pointer items-center gap-2 font-mono text-sm text-ink-soft">
      <input
        type="checkbox"
        checked={state.hiss}
        onChange={(event) => engine.setHiss(event.target.checked)}
      />
      Analog hiss
    </label>
  );

  // In the app, the toast region announces going offline. The text stays as the reason Play is off.
  const offline = toast ? (
    !online && (
      <p id="player-offline" className="font-mono text-sm text-ink-muted">
        {OFFLINE_MESSAGE}
      </p>
    )
  ) : (
    <div
      role="status"
      aria-label="Connection"
      className="font-mono text-sm text-ink-muted"
    >
      {!online && <p id="player-offline">{OFFLINE_MESSAGE}</p>}
    </div>
  );

  const emptyHint = !state.track && (
    <p className="font-mono text-sm text-ink-muted">
      Add a track to Side A to play it.
    </p>
  );

  // The tape window: the cassette, and the time bar along its bottom edge.
  const tapeWindow = (
    <div className="deck-window">
      <TapePreview design={design} engine={engine} compact={compact} />
      <TapeTimeBar
        side={state.side}
        elapsed={state.sideElapsed}
        length={state.sideLength}
      />
    </div>
  );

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
        <span
          key={pos}
          aria-hidden="true"
          className="deck-screw"
          data-pos={pos}
        />
      ))}
      <div aria-hidden="true" className="deck-strip">
        <span className="deck-engraving">CASSETTE DECK</span>
        <DeckLeds running={running} offline={!online} />
      </div>

      <div className="deck-bay">
        {compact ? (
          <>
            <DeckDisplay readout={readout} info={info} variant="line" />
            <div className="flex items-start gap-3">
              {tapeWindow}
              <div className="flex min-w-0 flex-1 flex-col gap-2 font-mono">
                {state.track && (
                  <div
                    aria-hidden="true"
                    className="flex min-w-0 flex-col gap-1"
                  >
                    <p
                      className="truncate font-bold text-ink"
                      title={state.track.title}
                    >
                      {state.track.title}
                    </p>
                    <p
                      className="truncate text-sm text-ink-muted"
                      title={state.track.artist}
                    >
                      {state.track.artist}
                    </p>
                    <p className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                      <span className="ui-chip ui-chip-source">
                        {state.track.source_badge}
                      </span>
                      {state.isPreview && (
                        <span className="text-ink-soft">{PREVIEW_LABEL}</span>
                      )}
                    </p>
                  </div>
                )}
                {emptyHint}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {flipButton}
                  {hissToggle}
                </div>
                {offline}
              </div>
            </div>
          </>
        ) : (
          <div className="deck-main">
            {tapeWindow}
            <div className="deck-side">
              <DeckDisplay readout={readout} info={info} variant="panel" />
              {emptyHint}
            </div>
            <div className="flex flex-col gap-2 font-mono w-full col-span-2 row-start-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 font-mono">
                {flipButton}
                {hissToggle}
              </div>
              <TapeEq engine={engine} running={state.status === "playing"} />
              {offline}
            </div>
          </div>
        )}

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
