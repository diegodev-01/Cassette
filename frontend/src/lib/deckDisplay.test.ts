import { describe, expect, it } from "vitest";
import type { PlayerState } from "../player/types";
import { makeTrack } from "../test/fixtures";
import { deckReadout, deckStatus, deckSummary } from "./deckDisplay";

function state(overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    status: "idle",
    side: "A",
    hasSideB: false,
    trackIndex: 0,
    queueLength: 0,
    track: null,
    isPreview: false,
    currentTime: 0,
    playableLength: 0,
    sideElapsed: 0,
    sideLength: 0,
    effectsMode: null,
    scrubbing: null,
    hiss: false,
    canPrevious: false,
    canNext: false,
    notices: [],
    unavailableIds: [],
    ...overrides,
  };
}

describe("deckStatus", () => {
  it.each([
    [{ status: "idle" as const }, true, "STOP"],
    [{ status: "paused" as const }, true, "PAUSE"],
    [{ status: "playing" as const }, true, "PLAY"],
    [{ status: "loading" as const }, true, "PLAY"],
    [{ status: "playing" as const, scrubbing: "forward" as const }, true, "FF"],
    [{ status: "paused" as const, scrubbing: "rewind" as const }, true, "REW"],
  ])("maps %j (online: %s) to %s", (partial, online, expected) => {
    const state = { scrubbing: null, ...partial } as Pick<PlayerState, "status" | "scrubbing">;
    expect(deckStatus(state, online)).toBe(expected);
  });

  it("shows OFFLINE while nothing runs without a connection", () => {
    expect(deckStatus({ status: "idle", scrubbing: null }, false)).toBe("OFFLINE");
    expect(deckStatus({ status: "paused", scrubbing: null }, false)).toBe("OFFLINE");
  });

  it("keeps showing PLAY for a track that is already running when the connection drops", () => {
    expect(deckStatus({ status: "playing", scrubbing: null }, false)).toBe("PLAY");
  });
});

describe("deckReadout", () => {
  const playing = state({
    status: "playing",
    side: "B",
    trackIndex: 2,
    queueLength: 5,
    track: makeTrack(),
    currentTime: 72.9,
    playableLength: 200,
  });

  it("shows side, a two digit track, elapsed and remaining as mm:ss, format and status", () => {
    expect(deckReadout(playing, "C-90", true)).toEqual({
      side: "B",
      track: "03",
      elapsed: "01:12",
      remaining: "-02:07",
      format: "C-90",
      status: "PLAY",
    });
  });

  it("never shows a negative remaining time", () => {
    expect(deckReadout({ ...playing, currentTime: 260 }, "C-60", true).remaining).toBe("-00:00");
  });

  it("shows dashes and zero time for a side with no track, and --- without a format", () => {
    const readout = deckReadout(state(), undefined, true);
    expect(readout).toMatchObject({
      track: "--",
      elapsed: "00:00",
      remaining: "-00:00",
      format: "---",
      status: "STOP",
    });
  });
});

describe("deckSummary", () => {
  it("says the display in one plain sentence", () => {
    const text = deckSummary({
      side: "A",
      track: "02",
      elapsed: "00:12",
      remaining: "-01:48",
      format: "C-60",
      status: "PAUSE",
    });
    expect(text).toBe(
      "Deck display: side A, track 2, C-60, paused, 00:12 elapsed, 01:48 remaining.",
    );
  });

  it("names an empty side and leaves out an unknown format", () => {
    const text = deckSummary({
      side: "B",
      track: "--",
      elapsed: "00:00",
      remaining: "-00:00",
      format: "---",
      status: "OFFLINE",
    });
    expect(text).toContain("side B, no track, offline");
    expect(text).not.toContain("---");
  });
});
