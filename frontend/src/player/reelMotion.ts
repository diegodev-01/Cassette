import { REEL_DEG_PER_SEC } from "./reels";

/**
 * Reel inertia. A real reel does not start or stop at once: it speeds up when the tape starts and
 * coasts to a halt when it stops. These functions are pure: they take a state and a time, and
 * return a number or a new state, so the frame loop only has to call them and write the result.
 *
 * The rule of `reels.ts` stays: while the tape plays at its normal speed, the reel angle follows
 * the playhead. Inertia shapes only the transitions (start, stop, fast-forward, rewind). The size
 * of the tape packs does not come from here, so it stays exact.
 */

/** How long the reels take to reach their running speed. */
export const REEL_ACCEL_MS = 400;
/** How long the reels take to coast to a halt. */
export const REEL_DECEL_MS = 600;
/** Fast-forward and rewind turn the reels this many times faster than play. */
export const REEL_SCRUB_FACTOR = 6;
/** While a reel catches up with the playhead after a ramp, the gap closes with this time constant. */
export const REEL_LAG_TAU_MS = 250;

export type ReelMode = "stopped" | "playing" | "forward" | "rewind";

/** Angular velocity, in degrees per second, that a mode runs at once it is up to speed. Negative turns back. */
export function targetVelocity(mode: ReelMode): number {
  switch (mode) {
    case "playing":
      return REEL_DEG_PER_SEC;
    case "forward":
      return REEL_DEG_PER_SEC * REEL_SCRUB_FACTOR;
    case "rewind":
      return -REEL_DEG_PER_SEC * REEL_SCRUB_FACTOR;
    case "stopped":
      return 0;
  }
}

/** The state of a reel's speed: the mode it heads for, when it started toward it, and from what speed. */
export interface ReelMotion {
  mode: ReelMode;
  /** Time (ms) the ramp toward the mode began. `-Infinity` when the reel is already up to speed. */
  since: number;
  /** Velocity (deg/s) at `since`. */
  from: number;
}

/** A reel that has been running in `mode` for good: no ramp left. */
export function settledMotion(mode: ReelMode): ReelMotion {
  return { mode, since: -Infinity, from: targetVelocity(mode) };
}

/** Ramp length for a change to `target`: a halt takes longer than a start. */
function rampMs(target: number): number {
  return target === 0 ? REEL_DECEL_MS : REEL_ACCEL_MS;
}

/** Smooth 0 to 1, with no jump in speed at either end. */
function smoothstep(progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  return p * p * (3 - 2 * p);
}

/**
 * The angular velocity (deg/s) of a reel at time `t` (ms): it moves from the speed it had when the
 * mode changed to the speed of the mode, over `REEL_ACCEL_MS` (a start) or `REEL_DECEL_MS` (a halt).
 */
export function reelAngularVelocity(motion: ReelMotion, t: number): number {
  const target = targetVelocity(motion.mode);
  if (motion.since === -Infinity) return target;
  const eased = smoothstep((t - motion.since) / rampMs(target));
  return motion.from + (target - motion.from) * eased;
}

/** True when the reel is up to speed in its mode at time `t`, so nothing is changing any more. */
export function isSettled(motion: ReelMotion, t: number): boolean {
  return motion.since === -Infinity || t - motion.since >= rampMs(targetVelocity(motion.mode));
}

/**
 * Switches to another mode at time `t`. The ramp starts from the speed the reel has at that moment,
 * so a change in the middle of a ramp does not make the speed jump.
 */
export function changeMode(motion: ReelMotion, mode: ReelMode, t: number): ReelMotion {
  if (mode === motion.mode) return motion;
  return { mode, since: t, from: reelAngularVelocity(motion, t) };
}

/** Everything the frame loop keeps between frames. */
export interface ReelDrive {
  motion: ReelMotion;
  /** Time (ms) of the last frame, or `null` before the first one. */
  time: number | null;
  /** Degrees the reels are ahead of the playhead angle (negative: behind). Closes up during play. */
  lag: number;
  /** The angle drawn at the last frame. */
  angle: number;
  /** The angle is the playhead angle plus `lag`. False while the reels are being driven by their speed. */
  following: boolean;
}

/** A drive for reels that are at rest or at speed in `mode`, with the angle on the playhead. */
export function initialDrive(mode: ReelMode, playheadAngle: number): ReelDrive {
  return { motion: settledMotion(mode), time: null, lag: 0, angle: playheadAngle, following: true };
}

/** Wraps a difference of angles to the range (-180, 180]. */
export function wrapAngle(degrees: number): number {
  const wrapped = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
}

/**
 * The angle to draw when no frame has run since the last one (a repaint when the player changes,
 * for example after a flip). Reels at rest or at speed follow the playhead, and reels in the
 * middle of a transition stay where the last frame left them.
 */
export function drawnAngle(drive: ReelDrive, playheadAngle: number): number {
  return drive.following ? playheadAngle + drive.lag : drive.angle;
}

/**
 * Advances the reels to the frame at time `t` (ms), in `mode`, with the playhead at
 * `playheadAngle`. There are three cases:
 *
 * - **Transition or scrub** (still ramping, or fast-forward and rewind): the angle moves by the
 *   velocity times the time since the last frame, and the gap to the playhead is remembered.
 * - **Playing at speed**: the angle is the playhead angle plus the remembered gap, which closes
 *   up on its own. With no gap, the angle is exactly the playhead angle.
 * - **Stopped at rest**: the angle stays where the coast left it, moving with the playhead if the
 *   playhead is moved (a flip or a seek).
 */
export function stepReel(drive: ReelDrive, mode: ReelMode, t: number, playheadAngle: number): ReelDrive {
  const motion = changeMode(drive.motion, mode, t);
  const dt = drive.time === null ? 0 : Math.max(0, t - drive.time) / 1000;
  const settled = isSettled(motion, t);

  if (settled && mode === "playing") {
    const lag = drive.lag * Math.exp(-(dt * 1000) / REEL_LAG_TAU_MS);
    return { motion, time: t, lag, angle: playheadAngle + lag, following: true };
  }
  if (settled && mode === "stopped") {
    return { motion, time: t, lag: drive.lag, angle: playheadAngle + drive.lag, following: true };
  }

  // Transitions and scrubbing: drive the angle by the speed. The speed at the end of the frame is
  // averaged with the one at its start, so a long frame does not overshoot a ramp.
  const before = drive.time === null ? t : drive.time;
  const velocity = (reelAngularVelocity(motion, before) + reelAngularVelocity(motion, t)) / 2;
  const angle = (((drive.angle + velocity * dt) % 360) + 360) % 360;
  return { motion, time: t, lag: wrapAngle(angle - playheadAngle), angle, following: false };
}

/** The reel mode for the state of the player. */
export function reelModeOf(state: {
  status: string;
  scrubbing: "forward" | "rewind" | null;
}): ReelMode {
  if (state.scrubbing === "forward") return "forward";
  if (state.scrubbing === "rewind") return "rewind";
  return state.status === "playing" ? "playing" : "stopped";
}
