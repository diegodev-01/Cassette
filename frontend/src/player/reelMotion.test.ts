import { describe, expect, it } from "vitest";
import {
  REEL_ACCEL_MS,
  REEL_DECEL_MS,
  REEL_LAG_TAU_MS,
  REEL_SCRUB_FACTOR,
  changeMode,
  drawnAngle,
  initialDrive,
  isSettled,
  reelAngularVelocity,
  reelModeOf,
  settledMotion,
  stepReel,
  targetVelocity,
  wrapAngle,
  type ReelDrive,
  type ReelMode,
} from "./reelMotion";
import { REEL_DEG_PER_SEC, reelAngle } from "./reels";

const PLAY = REEL_DEG_PER_SEC;
const SCRUB = REEL_DEG_PER_SEC * REEL_SCRUB_FACTOR;

describe("targetVelocity", () => {
  it("is the play speed for play, six times it for fast-forward, minus that for rewind, and 0 stopped", () => {
    expect(targetVelocity("playing")).toBe(PLAY);
    expect(targetVelocity("forward")).toBe(PLAY * 6);
    expect(targetVelocity("rewind")).toBe(-PLAY * 6);
    expect(targetVelocity("stopped")).toBe(0);
  });
});

describe("reelAngularVelocity", () => {
  const start = (mode: ReelMode, from: number, since = 1000) => ({ mode, since, from });

  it("is the full speed of the mode for a reel that is already settled in it", () => {
    expect(reelAngularVelocity(settledMotion("playing"), 123456)).toBe(PLAY);
    expect(reelAngularVelocity(settledMotion("stopped"), 5)).toBe(0);
  });

  it("ramps up from rest to the play speed over about 400 ms", () => {
    const motion = start("playing", 0);
    expect(REEL_ACCEL_MS).toBe(400);
    expect(reelAngularVelocity(motion, 1000)).toBe(0);
    expect(reelAngularVelocity(motion, 1000 + REEL_ACCEL_MS / 2)).toBeCloseTo(PLAY / 2, 8);
    expect(reelAngularVelocity(motion, 1000 + REEL_ACCEL_MS)).toBe(PLAY);
    expect(reelAngularVelocity(motion, 1000 + 5 * REEL_ACCEL_MS)).toBe(PLAY);
  });

  it("only goes up while ramping up, and has no jump at either end", () => {
    const motion = start("playing", 0);
    let last = -1;
    for (let t = 1000; t <= 1000 + REEL_ACCEL_MS; t += 10) {
      const v = reelAngularVelocity(motion, t);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
    // The speed changes slowly near both ends (zero acceleration).
    expect(reelAngularVelocity(motion, 1010)).toBeLessThan(PLAY * 0.01);
    expect(reelAngularVelocity(motion, 1000 + REEL_ACCEL_MS - 10)).toBeGreaterThan(PLAY * 0.99);
  });

  it("ramps down from the play speed to 0 over about 600 ms", () => {
    const motion = start("stopped", PLAY);
    expect(REEL_DECEL_MS).toBe(600);
    expect(reelAngularVelocity(motion, 1000)).toBe(PLAY);
    expect(reelAngularVelocity(motion, 1000 + REEL_DECEL_MS / 2)).toBeCloseTo(PLAY / 2, 8);
    expect(reelAngularVelocity(motion, 1000 + REEL_DECEL_MS)).toBe(0);
    expect(reelAngularVelocity(motion, 1000 + 3 * REEL_DECEL_MS)).toBe(0);
  });

  it("slows down more slowly than it speeds up", () => {
    const up = start("playing", 0);
    const down = start("stopped", PLAY);
    const at = 1000 + 300;
    // After 300 ms the start is further along than the stop.
    expect(reelAngularVelocity(up, at) / PLAY).toBeGreaterThan(1 - reelAngularVelocity(down, at) / PLAY);
  });

  it("fast-forward ramps to about 6 times the play speed, in the same direction", () => {
    const motion = start("forward", 0);
    expect(reelAngularVelocity(motion, 1000 + REEL_ACCEL_MS)).toBe(PLAY * 6);
    expect(reelAngularVelocity(motion, 1000 + REEL_ACCEL_MS)).toBeGreaterThan(0);
  });

  it("rewind ramps to about 6 times the play speed, in the opposite direction", () => {
    const motion = start("rewind", 0);
    expect(reelAngularVelocity(motion, 1000 + REEL_ACCEL_MS)).toBe(-PLAY * 6);
    expect(reelAngularVelocity(motion, 1000 + REEL_ACCEL_MS / 2)).toBeLessThan(0);
  });

  it("fast-forward from play starts from the play speed, not from rest", () => {
    const motion = start("forward", PLAY);
    expect(reelAngularVelocity(motion, 1000)).toBe(PLAY);
    expect(reelAngularVelocity(motion, 1000 + REEL_ACCEL_MS)).toBe(SCRUB);
  });

  it("goes through rest when the direction reverses (fast-forward to rewind)", () => {
    const motion = start("rewind", SCRUB);
    const middle = reelAngularVelocity(motion, 1000 + REEL_ACCEL_MS / 2);
    expect(middle).toBeCloseTo(0, 6);
    expect(reelAngularVelocity(motion, 1000 + REEL_ACCEL_MS)).toBe(-SCRUB);
  });
});

describe("changeMode", () => {
  it("keeps the same motion when the mode does not change", () => {
    const motion = settledMotion("playing");
    expect(changeMode(motion, "playing", 500)).toBe(motion);
  });

  it("starts the ramp from the speed the reel has at that moment (no jump)", () => {
    const first = changeMode(settledMotion("stopped"), "playing", 1000);
    const halfway = reelAngularVelocity(first, 1200);
    const second = changeMode(first, "stopped", 1200);
    expect(second.from).toBeCloseTo(halfway, 10);
    expect(reelAngularVelocity(second, 1200)).toBeCloseTo(halfway, 10);
  });
});

describe("isSettled", () => {
  it("is true for a settled motion and after the ramp has run its time", () => {
    expect(isSettled(settledMotion("playing"), 0)).toBe(true);
    const up = changeMode(settledMotion("stopped"), "playing", 1000);
    expect(isSettled(up, 1000)).toBe(false);
    expect(isSettled(up, 1000 + REEL_ACCEL_MS - 1)).toBe(false);
    expect(isSettled(up, 1000 + REEL_ACCEL_MS)).toBe(true);
    const down = changeMode(settledMotion("playing"), "stopped", 1000);
    expect(isSettled(down, 1000 + REEL_DECEL_MS - 1)).toBe(false);
    expect(isSettled(down, 1000 + REEL_DECEL_MS)).toBe(true);
  });
});

describe("wrapAngle", () => {
  it("wraps to (-180, 180]", () => {
    expect(wrapAngle(0)).toBe(0);
    expect(wrapAngle(190)).toBe(-170);
    expect(wrapAngle(-190)).toBe(170);
    expect(wrapAngle(540)).toBe(180);
    expect(wrapAngle(-180)).toBe(180);
    expect(wrapAngle(720)).toBe(0);
  });
});

describe("reelModeOf", () => {
  it("maps the player state to a reel mode", () => {
    expect(reelModeOf({ status: "playing", scrubbing: null })).toBe("playing");
    expect(reelModeOf({ status: "paused", scrubbing: null })).toBe("stopped");
    expect(reelModeOf({ status: "idle", scrubbing: null })).toBe("stopped");
    expect(reelModeOf({ status: "loading", scrubbing: null })).toBe("stopped");
    expect(reelModeOf({ status: "playing", scrubbing: "forward" })).toBe("forward");
    expect(reelModeOf({ status: "paused", scrubbing: "rewind" })).toBe("rewind");
  });
});

describe("stepReel", () => {
  /** Runs frames every `frameMs` from `from` to `to` (ms) with a playhead that moves in real time while playing. */
  function run(
    drive: ReelDrive,
    mode: ReelMode,
    from: number,
    to: number,
    playhead: (t: number) => number,
    frameMs = 16,
  ): ReelDrive {
    let current = drive;
    for (let t = from; t <= to; t += frameMs) current = stepReel(current, mode, t, reelAngle(playhead(t)));
    return current;
  }
  it("draws exactly the playhead angle for a tape that plays at its normal speed", () => {
    let drive = initialDrive("playing", reelAngle(12));
    for (const t of [0, 16, 33, 50, 700]) {
      drive = stepReel(drive, "playing", t, reelAngle(12 + t / 1000));
      expect(drive.angle).toBe(reelAngle(12 + t / 1000));
    }
  });

  it("draws exactly the playhead angle for a stopped tape that never moved, even if the playhead jumps", () => {
    let drive = initialDrive("stopped", reelAngle(5));
    drive = stepReel(drive, "stopped", 0, reelAngle(5));
    expect(drive.angle).toBe(reelAngle(5));
    drive = stepReel(drive, "stopped", 16, reelAngle(77));
    expect(drive.angle).toBe(reelAngle(77));
  });

  it("falls behind the playhead while the reels speed up, and then catches up with it", () => {
    let drive = initialDrive("stopped", 0);
    drive = stepReel(drive, "stopped", 0, 0);
    // Play starts at t = 1000. The playhead moves in real time from then on.
    const playhead = (t: number) => Math.max(0, t - 1000) / 1000;
    drive = run(drive, "playing", 1000, 1000 + REEL_ACCEL_MS, playhead);
    // Half the speed on average over the ramp: about 0.5 * 90 * 0.4 = 18 degrees behind.
    expect(drive.lag).toBeLessThan(-10);
    expect(drive.lag).toBeGreaterThan(-25);

    drive = run(drive, "playing", 1000 + REEL_ACCEL_MS + 16, 1000 + REEL_ACCEL_MS + 3000, playhead);
    expect(Math.abs(drive.lag)).toBeLessThan(0.01);
    expect(drive.angle).toBeCloseTo(reelAngle(playhead(drive.time!)), 1);
  });

  it("closes the gap with the time constant of REEL_LAG_TAU_MS", () => {
    const drive: ReelDrive = {
      motion: settledMotion("playing"),
      time: 0,
      lag: -20,
      angle: 0,
      following: true,
    };
    const next = stepReel(drive, "playing", REEL_LAG_TAU_MS, 0);
    expect(next.lag).toBeCloseTo(-20 * Math.exp(-1), 8);
  });

  it("coasts after a stop: the reels turn on a little, about a quarter turn of 27 degrees at most", () => {
    let drive = initialDrive("playing", reelAngle(10));
    drive = stepReel(drive, "playing", 0, reelAngle(10));
    // The playhead stops at t = 100.
    const frozen = reelAngle(10.1);
    drive = run(drive, "stopped", 116, 116 + REEL_DECEL_MS + 200, () => 10.1);
    expect(isSettled(drive.motion, 116 + REEL_DECEL_MS + 200)).toBe(true);
    // The reels went on past the frozen playhead angle by about 0.5 * 90 * 0.6 = 27 degrees.
    expect(drive.lag).toBeGreaterThan(20);
    expect(drive.lag).toBeLessThan(30);
    // At rest, the angle stays where the coast left it.
    const rest = stepReel(drive, "stopped", 5000, frozen);
    expect(rest.angle).toBeCloseTo(frozen + drive.lag, 6);
    expect(rest.following).toBe(true);
  });

  it("turns forward at six times the play speed while fast-forwarding", () => {
    let drive = initialDrive("stopped", 0);
    drive = stepReel(drive, "stopped", 0, 0);
    drive = run(drive, "forward", 100, 100 + REEL_ACCEL_MS + 100, () => 0);
    const before = drive.angle;
    const after = stepReel(drive, "forward", drive.time! + 100, 0).angle;
    const turned = ((((after - before) % 360) + 540) % 360) - 180;
    expect(turned).toBeCloseTo(SCRUB * 0.1, 3);
  });

  it("turns back at the same speed while rewinding", () => {
    let drive = initialDrive("stopped", 0);
    drive = stepReel(drive, "stopped", 0, 0);
    drive = run(drive, "rewind", 100, 100 + REEL_ACCEL_MS + 100, () => 0);
    const before = drive.angle;
    const after = stepReel(drive, "rewind", drive.time! + 100, 0).angle;
    const turned = ((((after - before) % 360) + 540) % 360) - 180;
    expect(turned).toBeCloseTo(-SCRUB * 0.1, 3);
  });

  it("keeps the angle continuous when the mode changes (no jump at the change)", () => {
    let drive = initialDrive("playing", reelAngle(3));
    drive = stepReel(drive, "playing", 0, reelAngle(3));
    const before = drive.angle;
    const changed = stepReel(drive, "forward", 16, reelAngle(3.016));
    const step = ((((changed.angle - before) % 360) + 540) % 360) - 180;
    // One frame at about the play speed: a degree or so, not a jump.
    expect(Math.abs(step)).toBeLessThan(2);
  });

  it("does not move with a time that has not advanced, and ignores a time that went backwards", () => {
    let drive = initialDrive("stopped", 0);
    drive = stepReel(drive, "stopped", 100, 0);
    drive = stepReel(drive, "forward", 100, 0);
    const same = stepReel(drive, "forward", 100, 0);
    expect(same.angle).toBe(drive.angle);
    const back = stepReel(drive, "forward", 50, 0);
    expect(back.angle).toBe(drive.angle);
  });

  it("keeps the angle between 0 and 360", () => {
    let drive = initialDrive("stopped", 0);
    drive = stepReel(drive, "stopped", 0, 0);
    drive = run(drive, "rewind", 10, 5000, () => 0);
    expect(drive.angle).toBeGreaterThanOrEqual(0);
    expect(drive.angle).toBeLessThan(360);
  });
});

describe("drawnAngle", () => {
  it("is the playhead angle plus the gap for reels that follow the playhead", () => {
    const drive: ReelDrive = { ...initialDrive("playing", 0), lag: 12, following: true };
    expect(drawnAngle(drive, 100)).toBe(112);
  });

  it("is the last angle for reels in the middle of a transition", () => {
    const drive: ReelDrive = { ...initialDrive("playing", 0), angle: 33, following: false };
    expect(drawnAngle(drive, 100)).toBe(33);
  });
});
