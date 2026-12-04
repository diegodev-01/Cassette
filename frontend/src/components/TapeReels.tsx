import { useEffect, useRef, useSyncExternalStore } from "react";
import { useDocumentVisible } from "../hooks/useDocumentVisible";
import { useReducedMotion } from "../hooks/useReducedMotion";
import type { PlayerEngine } from "../player/engine";
import { HUB_RADIUS, reelAngle, reelRadii } from "../player/reels";

interface TapeReelsProps {
  /** Tailwind classes for the hub of the reels. */
  accent: string;
  /** The player to follow. Without one the reels are a still drawing. */
  engine?: PlayerEngine;
}

/** How full the reels look when they are not following a player (or with reduced motion). */
const STILL_RADIUS = 0.7;

interface Refs {
  packs: (HTMLElement | null)[];
  hubs: (HTMLElement | null)[];
  bar: HTMLElement | null;
}

function Reel({ accent, index, refs }: { accent: string; index: 0 | 1; refs: Refs }) {
  return (
    <span className="relative flex h-10 w-10 items-center justify-center rounded-full border-2 border-chassis/40 bg-chassis/20">
      <span
        ref={(element) => {
          refs.packs[index] = element;
        }}
        data-reel="pack"
        className="absolute inset-0 rounded-full bg-chassis/70"
        style={{ transform: `scale(${STILL_RADIUS})` }}
      />
      <span
        ref={(element) => {
          refs.hubs[index] = element;
        }}
        data-reel="hub"
        className={`relative rounded-full border-2 border-dashed border-chassis/60 ${accent}`}
        style={{ width: `${HUB_RADIUS * 100}%`, height: `${HUB_RADIUS * 100}%` }}
      />
    </span>
  );
}

/** Draws the reels for the current position. Writes to the elements directly. */
function paint(engine: PlayerEngine, refs: Refs, reduced: boolean): void {
  const { elapsed, total } = engine.getSideProgress();
  if (reduced) {
    if (refs.bar) refs.bar.style.width = `${total > 0 ? Math.min(1, elapsed / total) * 100 : 0}%`;
    return;
  }
  const angle = reelAngle(engine.getCurrentTime());
  const radii = reelRadii(elapsed, total);
  // Reels turn counter-clockwise when the tape plays forward.
  for (const hub of refs.hubs) if (hub) hub.style.transform = `rotate(${-angle}deg)`;
  if (refs.packs[0]) refs.packs[0].style.transform = `scale(${radii.supply})`;
  if (refs.packs[1]) refs.packs[1].style.transform = `scale(${radii.takeUp})`;
}

const isMoving = (engine: PlayerEngine) => () => {
  const { status, scrubbing } = engine.getState();
  return status === "playing" || scrubbing !== null;
};

function LiveReels({ accent, engine }: { accent: string; engine: PlayerEngine }) {
  const reduced = useReducedMotion();
  const visible = useDocumentVisible();
  const moving = useSyncExternalStore(engine.subscribe, isMoving(engine), isMoving(engine));
  const refs = useRef<Refs>({ packs: [], hubs: [], bar: null });

  useEffect(() => {
    const draw = () => paint(engine, refs.current, reduced);
    draw();

    if (reduced || !moving || !visible) {
      // Nothing moves on its own. Repaint when the player changes (a flip, a seek, a new track).
      return engine.subscribe(draw);
    }

    let frame = 0;
    const loop = () => {
      draw();
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [engine, reduced, moving, visible]);

  return (
    <>
      <Reel accent={accent} index={0} refs={refs.current} />
      {reduced && (
        <span
          data-testid="reel-progress"
          className="mx-3 h-1.5 flex-1 overflow-hidden rounded bg-surface-inset/40"
        >
          <span
            ref={(element) => {
              refs.current.bar = element;
            }}
            className="block h-full bg-ink/80"
            style={{ width: "0%" }}
          />
        </span>
      )}
      <Reel accent={accent} index={1} refs={refs.current} />
    </>
  );
}

/**
 * The two reels of the cassette. With a player they follow its playhead: the angle comes from
 * `currentTime` at a constant speed, the supply pack shrinks and the take-up pack grows with the
 * time played on the side. A `requestAnimationFrame` loop writes to the elements through refs
 * (never React state), and it runs only while the tape moves and the tab is visible. With
 * `prefers-reduced-motion` the reels stay still and a progress bar takes their place.
 * Everything here is decoration, so the parent hides it from assistive technology.
 */
export function TapeReels({ accent, engine }: TapeReelsProps) {
  const still = useRef<Refs>({ packs: [], hubs: [], bar: null });
  if (engine) return <LiveReels accent={accent} engine={engine} />;
  return (
    <>
      <Reel accent={accent} index={0} refs={still.current} />
      <Reel accent={accent} index={1} refs={still.current} />
    </>
  );
}
