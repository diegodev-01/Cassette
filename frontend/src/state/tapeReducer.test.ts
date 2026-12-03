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
    expect(initialTapeState).toEqual({ tapeId: null, format: "C-60", sideA: [], sideB: [] });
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
      const state: TapeState = { ...initialTapeState, format: "C-90", sideA: [track("1", 1800), track("2", 60)] };
      expect(tapeReducer(state, { type: "setFormat", format: "C-60" })).toBe(state);
    });

    it("allows shrinking when Side A still fits", () => {
      const state: TapeState = { ...initialTapeState, format: "C-90", sideA: [track("1", 1800)] };
      expect(tapeReducer(state, { type: "setFormat", format: "C-60" }).format).toBe("C-60");
    });

    it("blocks shrinking to C-60 when Side B exceeds 30 minutes", () => {
      const state: TapeState = {
        ...initialTapeState,
        format: "C-90",
        sideA: [track("1", 600)],
        sideB: [{ track: track("2", 1801), explainability_note: "n" }],
      };
      expect(tapeReducer(state, { type: "setFormat", format: "C-60" })).toBe(state);
    });

    it("allows shrinking when both sides fit", () => {
      const state: TapeState = {
        ...initialTapeState,
        format: "C-90",
        sideA: [track("1", 1800)],
        sideB: [{ track: track("2", 1800), explainability_note: "n" }],
      };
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

    it("swaps neighbours", () => {
      expect(ids(tapeReducer(state, { type: "reorderTrack", from: 1, to: 2 }))).toEqual([
        "dz_1",
        "dz_3",
        "dz_2",
      ]);
    });

    it("moves first to last and last to first", () => {
      const firstToLast = tapeReducer(state, { type: "reorderTrack", from: 0, to: 2 });
      expect(ids(firstToLast)).toEqual(["dz_2", "dz_3", "dz_1"]);
      const lastToFirst = tapeReducer(firstToLast, { type: "reorderTrack", from: 2, to: 0 });
      expect(ids(lastToFirst)).toEqual(["dz_1", "dz_2", "dz_3"]);
    });

    it("moves the last track to index 0", () => {
      const four = withTracks(track("1"), track("2"), track("3"), track("4"));
      expect(ids(tapeReducer(four, { type: "reorderTrack", from: 3, to: 0 }))).toEqual([
        "dz_4",
        "dz_1",
        "dz_2",
        "dz_3",
      ]);
    });

    it("keeps the same state when from equals to", () => {
      expect(tapeReducer(state, { type: "reorderTrack", from: 1, to: 1 })).toBe(state);
    });

    it.each([
      [-1, 1],
      [3, 0],
      [0, -1],
      [1, 3],
      [5, 9],
    ])("ignores out-of-range indices (from %i, to %i)", (from, to) => {
      expect(tapeReducer(state, { type: "reorderTrack", from, to })).toBe(state);
    });

    it("ignores non-integer indices", () => {
      expect(tapeReducer(state, { type: "reorderTrack", from: 0.5, to: 2 })).toBe(state);
      expect(tapeReducer(state, { type: "reorderTrack", from: 0, to: Number.NaN })).toBe(state);
    });

    it("ignores reorders on an empty or single-track side", () => {
      expect(tapeReducer(initialTapeState, { type: "reorderTrack", from: 0, to: 1 })).toBe(
        initialTapeState,
      );
      const single = withTracks(track("1"));
      expect(tapeReducer(single, { type: "reorderTrack", from: 0, to: 0 })).toBe(single);
    });

    it("keeps format and capacity untouched", () => {
      const next = tapeReducer(state, { type: "reorderTrack", from: 0, to: 2 });
      expect(next.format).toBe(state.format);
      expect(next.sideA).toHaveLength(3);
    });
  });

  describe("Side B", () => {
    const entry = (id: string) => ({ track: track(id), explainability_note: `note ${id}` });

    it("setSideB replaces Side B and keeps Side A", () => {
      const state = { ...withTracks(track("1")), sideB: [entry("8")] };
      const next = tapeReducer(state, { type: "setSideB", entries: [entry("2"), entry("3")] });
      expect(next.sideB.map((e) => e.track.track_id)).toEqual(["dz_2", "dz_3"]);
      expect(next.sideA).toBe(state.sideA);
    });

    it("clearSideB removes Side B, and is a no-op when there is none", () => {
      const state = { ...initialTapeState, sideB: [entry("2")] };
      expect(tapeReducer(state, { type: "clearSideB" }).sideB).toEqual([]);
      expect(tapeReducer(initialTapeState, { type: "clearSideB" })).toBe(initialTapeState);
      expect(tapeReducer(initialTapeState, { type: "setSideB", entries: [] })).toBe(initialTapeState);
    });
  });

  describe("saved tapes", () => {
    const entry = (id: string) => ({ track: track(id), explainability_note: `note ${id}` });
    const TAPE = "11111111-1111-4111-8111-111111111111";

    it("loadTape replaces format, both sides and the tape id", () => {
      const state = { ...withTracks(track("9")), format: "C-60" as const };
      const next = tapeReducer(state, {
        type: "loadTape",
        tapeId: TAPE,
        format: "C-90",
        sideA: [track("1"), track("2")],
        sideB: [entry("3")],
      });
      expect(next.tapeId).toBe(TAPE);
      expect(next.format).toBe("C-90");
      expect(ids(next)).toEqual(["dz_1", "dz_2"]);
      expect(next.sideB.map((e) => e.explainability_note)).toEqual(["note 3"]);
    });

    it("markSaved sets the tape id, and is a no-op when it is already set", () => {
      const saved = tapeReducer(initialTapeState, { type: "markSaved", tapeId: TAPE });
      expect(saved.tapeId).toBe(TAPE);
      expect(tapeReducer(saved, { type: "markSaved", tapeId: TAPE })).toBe(saved);
    });

    it("detachTape clears the id only for the open tape", () => {
      const open = { ...initialTapeState, tapeId: TAPE };
      expect(tapeReducer(open, { type: "detachTape", tapeId: TAPE }).tapeId).toBeNull();
      expect(tapeReducer(open, { type: "detachTape", tapeId: "other" })).toBe(open);
    });

    describe("refreshTracks", () => {
      const stale = makeTrack({
        track_id: "dz_1",
        title: "Old",
        playback: { type: "external_only", url: null },
      });
      const fresh = makeTrack({ track_id: "dz_1", title: "New" });
      const open = {
        ...initialTapeState,
        tapeId: TAPE,
        sideA: [stale, track("2")],
        sideB: [{ track: stale, explainability_note: "kept" }],
      };

      it("swaps in fresh tracks on both sides and keeps notes and order", () => {
        const next = tapeReducer(open, { type: "refreshTracks", tapeId: TAPE, tracks: [fresh] });
        expect(next.sideA[0]).toBe(fresh);
        expect(ids(next)).toEqual(["dz_1", "dz_2"]);
        expect(next.sideB[0]).toEqual({ track: fresh, explainability_note: "kept" });
      });

      it("never adds a track that is no longer on the tape", () => {
        const next = tapeReducer(open, {
          type: "refreshTracks",
          tapeId: TAPE,
          tracks: [track("77")],
        });
        expect(ids(next)).toEqual(["dz_1", "dz_2"]);
      });

      it("ignores a refresh for a tape that is not open any more", () => {
        expect(tapeReducer(open, { type: "refreshTracks", tapeId: "other", tracks: [fresh] })).toBe(open);
        expect(
          tapeReducer(initialTapeState, { type: "refreshTracks", tapeId: TAPE, tracks: [fresh] }),
        ).toBe(initialTapeState);
      });
    });
  });
});
