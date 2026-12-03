import { describe, expect, it } from "vitest";
import { formatDuration } from "./format";

describe("formatDuration", () => {
  it.each([
    [0, "0:00"],
    [5, "0:05"],
    [224, "3:44"],
    [600, "10:00"],
    [3725, "62:05"],
  ])("formats %i seconds as %s", (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected);
  });

  it("clamps negatives and drops fractions", () => {
    expect(formatDuration(-3)).toBe("0:00");
    expect(formatDuration(59.9)).toBe("0:59");
  });
});
