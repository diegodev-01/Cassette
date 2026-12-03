import { describe, expect, it } from "vitest";
import { HUB_RADIUS, REEL_DEG_PER_SEC, reelAngle, reelRadii } from "./reels";

describe("reelAngle", () => {
  it("starts at 0 and turns at a constant speed", () => {
    expect(reelAngle(0)).toBe(0);
    expect(reelAngle(1)).toBe(REEL_DEG_PER_SEC);
    expect(reelAngle(2)).toBe(REEL_DEG_PER_SEC * 2);
  });

  it("does not depend on how long the track is or where it is: same speed all the way", () => {
    const step = reelAngle(11) - reelAngle(10);
    expect(reelAngle(101) - reelAngle(100)).toBeCloseTo(step % 360);
  });

  it("wraps at 360 degrees", () => {
    expect(reelAngle(4)).toBe(0);
    expect(reelAngle(5)).toBe(REEL_DEG_PER_SEC);
    for (const time of [0, 0.3, 17.77, 123.4, 3600]) {
      const angle = reelAngle(time);
      expect(angle).toBeGreaterThanOrEqual(0);
      expect(angle).toBeLessThan(360);
    }
  });

  it("goes back when the position goes back, so a rewind turns the reels the other way", () => {
    expect(reelAngle(1.5)).toBeLessThan(reelAngle(2));
    expect(reelAngle(-1)).toBe(360 - REEL_DEG_PER_SEC);
    expect(reelAngle(-4)).toBe(0);
  });

  it("takes the speed as an argument", () => {
    expect(reelAngle(2, 45)).toBe(90);
  });
});

describe("reelRadii", () => {
  it("starts with a full supply reel and an empty take-up reel", () => {
    const { supply, takeUp } = reelRadii(0, 1800);
    expect(supply).toBeCloseTo(1);
    expect(takeUp).toBeCloseTo(HUB_RADIUS);
  });

  it("ends with an empty supply reel and a full take-up reel", () => {
    const { supply, takeUp } = reelRadii(1800, 1800);
    expect(supply).toBeCloseTo(HUB_RADIUS);
    expect(takeUp).toBeCloseTo(1);
  });

  it("shrinks the supply reel and grows the take-up reel as time passes", () => {
    let last = reelRadii(0, 1000);
    for (const elapsed of [100, 250, 500, 750, 900, 1000]) {
      const next = reelRadii(elapsed, 1000);
      expect(next.supply).toBeLessThan(last.supply);
      expect(next.takeUp).toBeGreaterThan(last.takeUp);
      last = next;
    }
  });

  it("keeps the tape on the two reels constant: the areas of the packs add up", () => {
    const area = (radius: number) => radius ** 2 - HUB_RADIUS ** 2;
    for (const elapsed of [0, 125, 600, 1000]) {
      const { supply, takeUp } = reelRadii(elapsed, 1000);
      expect(area(supply) + area(takeUp)).toBeCloseTo(1 - HUB_RADIUS ** 2);
    }
  });

  it("is symmetric at the middle of the side", () => {
    const { supply, takeUp } = reelRadii(500, 1000);
    expect(supply).toBeCloseTo(takeUp);
  });

  it("clamps out-of-range input", () => {
    expect(reelRadii(-50, 1000)).toEqual(reelRadii(0, 1000));
    expect(reelRadii(5000, 1000)).toEqual(reelRadii(1000, 1000));
  });

  it.each([
    [0, 0],
    [10, 0],
    [Number.NaN, 100],
    [Number.POSITIVE_INFINITY, 100],
  ])("treats elapsed %s of total %s as the start", (elapsed, total) => {
    const { supply, takeUp } = reelRadii(elapsed, total);
    expect(supply).toBeCloseTo(1);
    expect(takeUp).toBeCloseTo(HUB_RADIUS);
  });
});
