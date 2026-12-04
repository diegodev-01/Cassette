import { describe, expect, it } from "vitest";
import { makeTrack } from "../test/fixtures";
import {
  TAPE_FORMATS,
  canAddTrack,
  canChangeFormat,
  remainingSeconds,
  usedSeconds,
} from "./tape";

const track = (id: string, duration_sec: number) =>
  makeTrack({ track_id: `dz_${id}`, duration_sec });

describe("TAPE_FORMATS", () => {
  it("defines per-side capacity in seconds", () => {
    expect(TAPE_FORMATS["C-60"]).toBe(1800);
    expect(TAPE_FORMATS["C-90"]).toBe(2700);
  });
});

describe("usedSeconds / remainingSeconds", () => {
  it("is zero for an empty side", () => {
    expect(usedSeconds([])).toBe(0);
    expect(remainingSeconds("C-60", [])).toBe(1800);
  });

  it("sums full duration_sec values", () => {
    const tracks = [track("1", 200), track("2", 300)];
    expect(usedSeconds(tracks)).toBe(500);
    expect(remainingSeconds("C-60", tracks)).toBe(1300);
    expect(remainingSeconds("C-90", tracks)).toBe(2200);
  });

  it("ignores preview length (a 30s preview of a 5 min track counts 5 min)", () => {
    const t = makeTrack({ duration_sec: 300, playback: { type: "preview", url: "https://x/p.mp3" } });
    expect(usedSeconds([t])).toBe(300);
  });

  it("never returns negative remaining time", () => {
    expect(remainingSeconds("C-60", [track("1", 2000)])).toBe(0);
  });
});

describe("canAddTrack", () => {
  it("accepts a track that fits", () => {
    expect(canAddTrack("C-60", [track("1", 600)], track("2", 600))).toEqual({ ok: true });
  });

  it("accepts a track that fills the side exactly", () => {
    expect(canAddTrack("C-60", [track("1", 1500)], track("2", 300))).toEqual({ ok: true });
  });

  it("rejects a track one second over capacity", () => {
    expect(canAddTrack("C-60", [track("1", 1500)], track("2", 301))).toEqual({
      ok: false,
      reason: "over_capacity",
    });
  });

  it("rejects a track already on the side by track_id", () => {
    const existing = track("1", 100);
    expect(canAddTrack("C-60", [existing], { ...existing, title: "Other title" })).toEqual({
      ok: false,
      reason: "duplicate",
    });
  });

  it("rejects a track already on the other side", () => {
    expect(canAddTrack("C-60", [track("1", 100)], track("2", 100), [track("2", 100)])).toEqual({
      ok: false,
      reason: "duplicate",
    });
  });

  it("does not count the other side's length against capacity", () => {
    expect(canAddTrack("C-60", [], track("1", 1800), [track("2", 1800)])).toEqual({ ok: true });
  });

  it("reports duplicate before over_capacity", () => {
    const existing = track("1", 1800);
    expect(canAddTrack("C-60", [existing], existing)).toEqual({ ok: false, reason: "duplicate" });
  });

  it("uses the capacity of the given format", () => {
    const tracks = [track("1", 1700)];
    const incoming = track("2", 600);
    expect(canAddTrack("C-60", tracks, incoming).ok).toBe(false);
    expect(canAddTrack("C-90", tracks, incoming).ok).toBe(true);
  });
});

describe("canChangeFormat", () => {
  it("allows growing to C-90", () => {
    expect(canChangeFormat("C-90", [track("1", 1800)])).toBe(true);
  });

  it("allows shrinking when the side still fits (boundary included)", () => {
    expect(canChangeFormat("C-60", [track("1", 1800)])).toBe(true);
  });

  it("blocks shrinking when the side exceeds the new capacity", () => {
    expect(canChangeFormat("C-60", [track("1", 1800), track("2", 1)])).toBe(false);
  });

  it("blocks shrinking when only Side B exceeds the new capacity", () => {
    expect(canChangeFormat("C-60", [track("1", 600)], [track("2", 1801)])).toBe(false);
  });

  it("allows shrinking when both sides still fit", () => {
    expect(canChangeFormat("C-60", [track("1", 1800)], [track("2", 1800)])).toBe(true);
  });

  it("treats Side B as optional", () => {
    expect(canChangeFormat("C-60", [track("1", 600)], [])).toBe(true);
  });
});
