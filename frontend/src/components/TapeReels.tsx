import { useEffect, useRef, useSyncExternalStore } from "react";
import { useDocumentVisible } from "../hooks/useDocumentVisible";
import { useReducedMotion } from "../hooks/useReducedMotion";
import type { PlayerEngine } from "../player/engine";
import {
  drawnAngle,
  initialDrive,
  isSettled,
  reelModeOf,
  stepReel,
  type ReelDrive,
} from "../player/reelMotion";
import { HUB_RADIUS, reelAngle, reelRadii } from "../player/reels";
import { REEL_CENTERS, REEL_RADIUS } from "./cassette/geometry";

interface TapeReelsProps {
  /** Fill of the reel hubs. */
  accent: string;
  /** Colour of the spokes inside the hubs. */
  spoke?: string;
  /** Fill of the magnetic tape packs. */
  tape?: string;
  /** The player to follow. Without one the reels are a still drawing. */
  engine?: PlayerEngine;
}

/** How full the reels look when they are not following a player (or with reduced motion). */
const STILL_RADIUS = 0.7;

/** The six teeth inside a hub, in degrees. */
const SPOKE_ANGLES = [0, 60, 120, 180, 240, 300];
const HUB_PX = HUB_RADIUS * REEL_RADIUS;

/** Both transforms turn and scale around the middle of the element's own box. */
const ABOUT_CENTER = { transformBox: "fill-box", transformOrigin: "center" } as const;

interface Refs {
  packs: (SVGElement | null)[];
  hubs: (SVGElement | null)[];
}

const newRefs = (): Refs => ({ packs: [], hubs: [] });

interface ReelProps {
  accent: string;
  spoke: string;
  tape: string;
  index: 0 | 1;
  refs: Refs;
}

function Reel({ accent, spoke, tape, index, refs }: ReelProps) {
  const { x, y } = REEL_CENTERS[index];
  return (
    <g data-part="reel">
      {/* The reel flange, seen behind the tape pack. */}
      <circle cx={x} cy={y} r={REEL_RADIUS + 2.5} fill="#0a0a0b" stroke="#2c2d31" strokeWidth={1.2} />
      <circle
        ref={(element) => {
          refs.packs[index] = element;
        }}
        data-reel="pack"
        cx={x}
        cy={y}
        r={REEL_RADIUS}
        fill={tape}
        style={{ ...ABOUT_CENTER, transform: `scale(${STILL_RADIUS})` }}
      />
      <g
        ref={(element) => {
          refs.hubs[index] = element;
        }}
        data-reel="hub"
        style={ABOUT_CENTER}
      >
        <circle cx={x} cy={y} r={HUB_PX} fill={accent} stroke="#000" strokeOpacity={0.45} strokeWidth={1} />
        {SPOKE_ANGLES.map((angle) => (
          <line
            key={angle}
            x1={x}
            y1={y - 4.4}
            x2={x}
            y2={y - HUB_PX + 1.2}
            stroke={spoke}
            strokeWidth={2.4}
            strokeLinecap="round"
            transform={`rotate(${angle} ${x} ${y})`}
          />
        ))}
        <circle cx={x} cy={y} r={3.6} fill="#0a0a0b" />
      </g>
    </g>
  );
}

/**
 * Draws the reels at `angle`. Writes to the elements directly: transforms only. The pack radius
 * is exact, from the time played on the side, whatever the reels are doing.
 */
function paintReels(engine: PlayerEngine, refs: Refs, angle: number): void {
  const { elapsed, total } = engine.getSideProgress();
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

function LiveReels({
  accent,
  spoke,
  tape,
  engine,
}: {
  accent: string;
  spoke: string;
  tape: string;
  engine: PlayerEngine;
}) {
  const reduced = useReducedMotion();
  const visible = useDocumentVisible();
  const moving = useSyncExternalStore(engine.subscribe, isMoving(engine), isMoving(engine));
  const refs = useRef<Refs>(newRefs());
  /** The speed and angle of the reels between frames. A ref, never React state. */
  const drive = useRef<ReelDrive | null>(null);

  useEffect(() => {
    // Reduced motion: the reels stay still. The deck's time strip shows the progress.
    if (reduced) return;

    const modeNow = () => reelModeOf(engine.getState());
    const playhead = () => reelAngle(engine.getCurrentTime());
    drive.current ??= initialDrive(modeNow(), playhead());

    /** Draws the reels as they are now, without advancing time (the player changed, no frame ran). */
    const repaint = () => {
      const current = drive.current!;
      const angle = drawnAngle(current, playhead());
      drive.current = { ...current, angle };
      paintReels(engine, refs.current, angle);
    };
    // Frames run while the tape moves, and after it stops until the reels have coasted to a halt.
    const needsFrames = () => {
      const current = drive.current!;
      return (
        modeNow() !== "stopped" ||
        current.motion.mode !== "stopped" ||
        !isSettled(current.motion, current.time ?? 0)
      );
    };

    repaint();
    if (!visible || !needsFrames()) {
      // Nothing moves on its own. Repaint when the player changes (a flip, a seek, a new track).
      return engine.subscribe(repaint);
    }

    let frame = 0;
    let release: (() => void) | undefined;
    const loop = (time: number) => {
      const next = stepReel(drive.current!, modeNow(), time, playhead());
      drive.current = next;
      paintReels(engine, refs.current, next.angle);
      if (needsFrames()) frame = requestAnimationFrame(loop);
      else release = engine.subscribe(repaint);
    };
    frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame);
      release?.();
    };
    // `moving` restarts the loop when the tape starts, after it ran out because the reels settled.
  }, [engine, reduced, moving, visible]);

  return (
    <>
      <Reel accent={accent} spoke={spoke} tape={tape} index={0} refs={refs.current} />
      <Reel accent={accent} spoke={spoke} tape={tape} index={1} refs={refs.current} />
    </>
  );
}

/**
 * The two reels of the cassette, drawn as SVG groups inside the cassette drawing. With a player
 * they follow its playhead: while the tape plays at its normal speed the angle comes from
 * `currentTime` at a constant speed, the supply pack shrinks and the take-up pack grows with the
 * time played on the side. The reels speed up when the tape starts, coast to a halt when it stops,
 * and spin about six times faster while fast-forwarding or rewinding (see `player/reelMotion.ts`).
 * A `requestAnimationFrame` loop writes to the elements through refs (never React state). It runs
 * only while the tape moves or the reels are still coasting, and while the tab is visible. With
 * `prefers-reduced-motion` the reels stay still, and the time strip of the deck (see `Player`) is
 * the progress display. Everything here is decoration, so the parent hides it from assistive
 * technology.
 */
export function TapeReels({ accent, spoke = "#2a2b2f", tape = "#4a3020", engine }: TapeReelsProps) {
  const still = useRef<Refs>(newRefs());
  if (engine) return <LiveReels accent={accent} spoke={spoke} tape={tape} engine={engine} />;
  return (
    <>
      <Reel accent={accent} spoke={spoke} tape={tape} index={0} refs={still.current} />
      <Reel accent={accent} spoke={spoke} tape={tape} index={1} refs={still.current} />
    </>
  );
}
