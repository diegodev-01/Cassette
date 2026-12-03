import { describe, expect, it } from "vitest";
import { makeTrack } from "../test/fixtures";
import { initialTapeState, tapeReducer, type TapeState } from "./tapeReducer";

const track = (id: string, duration_sec = 200) =>
  makeTrack({ track_id: `dz_${id}`, title: `Song ${id}`, duration_sec });

const withTracks = (...tracks: ReturnType<typeof track>[]): TapeState => ({
  ...initialTapeState,
  sideA: tracks,
});

const ids = (state: TapeState) => state.sideA.map((t) => t.track_id);

describe("tapeReducer", () => {
  it("starts empty on C-60", () => {
    expect(initialTapeState).toEqual({ format: "C-60", sideA: [] });
  });

  describe("addTrack", () => {
    it("appends a track that fits", () => {
      const next = tapeReducer(initialTapeState, { type: "addTrack", track: track("1") });
      expect(ids(next)).toEqual(["dz_1"]);
    });

    it("ignores a duplicate track_id", () => {
      const state = withTracks(track("1"));
      expect(tapeReducer(state, { type: "addTrack", track: track("1") })).toBe(state);
    });

    it("ignores a track that exceeds the remaining capacity", () => {
      const state = withTracks(track("1", 1700));
      expect(tapeReducer(state, { type: "addTrack", track: track("2", 101) })).toBe(state);
    });

    it("accepts a track that fills the side exactly", () => {
      const state = withTracks(track("1", 1700));
      expect(ids(tapeReducer(state, { type: "addTrack", track: track("2", 100) }))).toEqual([
        "dz_1",
        "dz_2",
      ]);
    });
  });

  describe("removeTrack", () => {
    it("removes by track_id", () => {
      const state = withTracks(track("1"), track("2"));
      expect(ids(tapeReducer(state, { type: "removeTrack", trackId: "dz_1" }))).toEqual(["dz_2"]);
    });

    it("ignores an unknown track_id", () => {
      const state = withTracks(track("1"));
      expect(tapeReducer(state, { type: "removeTrack", trackId: "dz_9" })).toBe(state);
    });
  });

  describe("setFormat", () => {
    it("switches to C-90", () => {
      const next = tapeReducer(initialTapeState, { type: "setFormat", format: "C-90" });
      expect(next.format).toBe("C-90");
    });

    it("blocks shrinking to C-60 when Side A exceeds 30 minutes", () => {
      const state: TapeState = { format: "C-90", sideA: [track("1", 1800), track("2", 60)] };
      expect(tapeReducer(state, { type: "setFormat", format: "C-60" })).toBe(state);
    });

    it("allows shrinking when Side A still fits", () => {
      const state: TapeState = { format: "C-90", sideA: [track("1", 1800)] };
      expect(tapeReducer(state, { type: "setFormat", format: "C-60" }).format).toBe("C-60");
    });

    it("returns the same state when the format is unchanged", () => {
      expect(tapeReducer(initialTapeState, { type: "setFormat", format: "C-60" })).toBe(
        initialTapeState,
      );
    });
  });

  describe("reorderTrack", () => {
    const state = withTracks(track("1"), track("2"), track("3"));

    it("moves a track forward", () => {
      expect(ids(tapeReducer(state, { type: "reorderTrack", from: 0, to: 2 }))).toEqual([
        "dz_2",
        "dz_3",
        "dz_1",
      ]);
    });

    it("moves a track backward", () => {
      expect(ids(tapeReducer(state, { type: "reorderTrack", from: 2, to: 0 }))).toEqual([
        "dz_3",
        "dz_1",
        "dz_2",
      ]);
    });

    it("does not mutate the previous state", () => {
      tapeReducer(state, { type: "reorderTrack", from: 0, to: 2 });
      expect(ids(state)).toEqual(["dz_1", "dz_2", "dz_3"]);
    });
  });
});
