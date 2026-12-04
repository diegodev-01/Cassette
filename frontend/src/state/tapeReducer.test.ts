import { describe, expect, it } from "vitest";
import { DEFAULT_TAPE_DESIGN } from "../domain/design";
import { makeTrack } from "../test/fixtures";
import { stateSignature } from "./tapeSignature";
import { initialTapeState, isSideBStale, tapeReducer, type TapeState } from "./tapeReducer";

const track = (id: string, duration_sec = 200) =>
  makeTrack({ track_id: `dz_${id}`, title: `Song ${id}`, duration_sec });

const withTracks = (...tracks: ReturnType<typeof track>[]): TapeState => ({
  ...initialTapeState,
  sideA: tracks,
});

const ids = (state: TapeState) => state.sideA.map((t) => t.track_id);

describe("tapeReducer", () => {
  it("starts empty on C-60", () => {
    expect(initialTapeState).toEqual({
      tapeId: null,
      format: "C-60",
      sideA: [],
      sideB: [],
      sideBBasis: null,
      sideBLanguages: [],
    });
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

    it("ignores a track that is already on Side B", () => {
      const state = {
        ...withTracks(track("1")),
        sideB: [{ track: track("2"), explainability_note: "n", origin: "catalog" as const }],
      };
      expect(tapeReducer(state, { type: "addTrack", track: track("2") })).toBe(state);
    });

    it("lets Side B fill its own capacity without blocking Side A", () => {
      const state = {
        ...initialTapeState,
        sideB: [{ track: track("2", 1800), explainability_note: "n", origin: "catalog" as const }],
      };
      expect(ids(tapeReducer(state, { type: "addTrack", track: track("1", 1800) }))).toEqual(["dz_1"]);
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
        sideB: [{ track: track("2", 1801), explainability_note: "n", origin: "catalog" as const }],
      };
      expect(tapeReducer(state, { type: "setFormat", format: "C-60" })).toBe(state);
    });

    it("allows shrinking when both sides fit", () => {
      const state: TapeState = {
        ...initialTapeState,
        format: "C-90",
        sideA: [track("1", 1800)],
        sideB: [{ track: track("2", 1800), explainability_note: "n", origin: "catalog" as const }],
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
    const entry = (id: string) => ({ track: track(id), explainability_note: `note ${id}`, origin: "catalog" as const });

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

  describe("resetTape and stale Side B", () => {
    const entry = (id: string) => ({ track: track(id), explainability_note: `note ${id}`, origin: "catalog" as const });
    const withSideB = (): TapeState =>
      tapeReducer(
        { ...withTracks(track("1"), track("2")), tapeId: "11111111-1111-4111-8111-111111111111", format: "C-90" },
        { type: "setSideB", entries: [entry("8")] },
      );

    it("resetTape returns a blank C-60 tape with no id and no Side B", () => {
      expect(tapeReducer(withSideB(), { type: "resetTape" })).toBe(initialTapeState);
    });

    it("is not stale right after Side B is generated", () => {
      expect(isSideBStale(withSideB())).toBe(false);
    });

    it("is stale after Side A gets a track, loses one, or is reordered", () => {
      const state = withSideB();
      expect(isSideBStale(tapeReducer(state, { type: "addTrack", track: track("3") }))).toBe(true);
      expect(isSideBStale(tapeReducer(state, { type: "removeTrack", trackId: "dz_1" }))).toBe(true);
      expect(isSideBStale(tapeReducer(state, { type: "reorderTrack", from: 0, to: 1 }))).toBe(true);
    });

    it("stops being stale when Side A returns to what Side B was generated for", () => {
      const edited = tapeReducer(withSideB(), { type: "removeTrack", trackId: "dz_2" });
      expect(isSideBStale(edited)).toBe(true);
      expect(isSideBStale(tapeReducer(edited, { type: "addTrack", track: track("2") }))).toBe(false);
    });

    it("never clears Side B by itself when Side A changes", () => {
      const next = tapeReducer(withSideB(), { type: "removeTrack", trackId: "dz_1" });
      expect(next.sideB).toHaveLength(1);
    });

    it("regenerating takes the new Side A as the basis", () => {
      const edited = tapeReducer(withSideB(), { type: "addTrack", track: track("3") });
      const regenerated = tapeReducer(edited, { type: "setSideB", entries: [entry("9")] });
      expect(isSideBStale(regenerated)).toBe(false);
    });

    it("is not stale without Side B", () => {
      const cleared = tapeReducer(withSideB(), { type: "clearSideB" });
      expect(cleared.sideBBasis).toBeNull();
      expect(isSideBStale(tapeReducer(cleared, { type: "addTrack", track: track("3") }))).toBe(false);
    });

    it("a loaded tape starts in sync", () => {
      const loaded = tapeReducer(initialTapeState, {
        type: "loadTape",
        tapeId: "11111111-1111-4111-8111-111111111111",
        format: "C-60",
        sideA: [track("1")],
        sideB: [entry("8")],
      });
      expect(isSideBStale(loaded)).toBe(false);
      expect(isSideBStale(tapeReducer(loaded, { type: "addTrack", track: track("2") }))).toBe(true);
    });
  });

  describe("saved tapes", () => {
    const entry = (id: string) => ({ track: track(id), explainability_note: `note ${id}`, origin: "catalog" as const });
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
        sideB: [{ track: stale, explainability_note: "kept", origin: "catalog" as const }],
      };

      it("swaps in fresh tracks on both sides and keeps notes and order", () => {
        const next = tapeReducer(open, { type: "refreshTracks", tapeId: TAPE, tracks: [fresh] });
        expect(next.sideA[0]).toBe(fresh);
        expect(ids(next)).toEqual(["dz_1", "dz_2"]);
        expect(next.sideB[0]).toEqual({ track: fresh, explainability_note: "kept", origin: "catalog" });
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
  describe("replaceSideBEntry", () => {
    const entry = (id: string, origin: "live" | "catalog" = "catalog", note = `note ${id}`) => ({
      track: track(id),
      explainability_note: note,
      origin,
    });
    const withSideB = (...ids: string[]): TapeState => ({
      ...withTracks(track("1")),
      sideB: ids.map((id) => entry(id)),
      sideBBasis: ["dz_1"],
    });

    it("swaps the entry at the index in place, with its new note and origin", () => {
      const state = withSideB("8", "9", "10");
      const next = tapeReducer(state, {
        type: "replaceSideBEntry",
        index: 1,
        trackId: "dz_9",
        entry: entry("20", "live", "new note"),
      });
      expect(next.sideB.map((e) => e.track.track_id)).toEqual(["dz_8", "dz_20", "dz_10"]);
      expect(next.sideB[1]).toMatchObject({ explainability_note: "new note", origin: "live" });
      expect(next.sideB[0]).toBe(state.sideB[0]);
      expect(next.sideB[2]).toBe(state.sideB[2]);
      expect(next.sideBBasis).toEqual(["dz_1"]);
      expect(next.sideA).toBe(state.sideA);
    });

    it("does not change the state it was given", () => {
      const state = withSideB("8", "9");
      tapeReducer(state, { type: "replaceSideBEntry", index: 0, trackId: "dz_8", entry: entry("20") });
      expect(state.sideB.map((e) => e.track.track_id)).toEqual(["dz_8", "dz_9"]);
    });

    it.each([[-1], [2], [0.5], [Number.NaN]])("ignores the out-of-range index %s", (index) => {
      const state = withSideB("8", "9");
      expect(
        tapeReducer(state, { type: "replaceSideBEntry", index, trackId: "dz_8", entry: entry("20") }),
      ).toBe(state);
    });

    it("ignores an answer for a track that is no longer at that index", () => {
      const state = withSideB("8", "9");
      expect(
        tapeReducer(state, { type: "replaceSideBEntry", index: 0, trackId: "dz_9", entry: entry("20") }),
      ).toBe(state);
    });

    it("ignores a replacement that is already on Side B at another index", () => {
      const state = withSideB("8", "9");
      expect(
        tapeReducer(state, { type: "replaceSideBEntry", index: 0, trackId: "dz_8", entry: entry("9") }),
      ).toBe(state);
    });

    it("changes the signature the editor compares, so the tape counts as edited", () => {
      const state = withSideB("8", "9");
      const next = tapeReducer(state, {
        type: "replaceSideBEntry",
        index: 0,
        trackId: "dz_8",
        entry: entry("20"),
      });
      expect(stateSignature(next, DEFAULT_TAPE_DESIGN)).not.toBe(stateSignature(state, DEFAULT_TAPE_DESIGN));
    });
  });
});

describe("tapeReducer: Side B languages", () => {
  it("setSideBLanguages stores the selection in display order, without repeats", () => {
    const next = tapeReducer(initialTapeState, {
      type: "setSideBLanguages",
      languages: ["es", "en", "es"],
    });
    expect(next.sideBLanguages).toEqual(["en", "es"]);
  });

  it("returns the same state when the selection does not change", () => {
    const state = tapeReducer(initialTapeState, { type: "setSideBLanguages", languages: ["es"] });
    expect(tapeReducer(state, { type: "setSideBLanguages", languages: ["es"] })).toBe(state);
    expect(tapeReducer(initialTapeState, { type: "setSideBLanguages", languages: [] })).toBe(
      initialTapeState,
    );
  });

  it("does not touch Side B, its basis or Side A", () => {
    const entry = { track: track("8"), explainability_note: "n", origin: "live" as const };
    const state = tapeReducer(
      { ...initialTapeState, sideA: [track("1")], sideB: [entry], sideBBasis: ["dz_1"] },
      { type: "setSideBLanguages", languages: ["ja"] },
    );
    expect(state.sideB).toEqual([entry]);
    expect(state.sideBBasis).toEqual(["dz_1"]);
    expect(state.sideA.map((t) => t.track_id)).toEqual(["dz_1"]);
    expect(isSideBStale(state)).toBe(false);
  });

  it("loadTape restores the selection of a saved tape, and any language when it has none", () => {
    const load = { type: "loadTape" as const, tapeId: "t", format: "C-60" as const, sideA: [], sideB: [] };
    expect(tapeReducer(initialTapeState, { ...load, sideBLanguages: ["fr", "en"] }).sideBLanguages).toEqual([
      "en",
      "fr",
    ]);
    const had = tapeReducer(initialTapeState, { type: "setSideBLanguages", languages: ["ja"] });
    expect(tapeReducer(had, load).sideBLanguages).toEqual([]);
  });

  it("resetTape starts a blank tape with the default selection, or any language", () => {
    const had = tapeReducer(initialTapeState, { type: "setSideBLanguages", languages: ["ja"] });
    expect(tapeReducer(had, { type: "resetTape" })).toBe(initialTapeState);
    expect(tapeReducer(had, { type: "resetTape", sideBLanguages: [] })).toBe(initialTapeState);
    const fresh = tapeReducer(had, { type: "resetTape", sideBLanguages: ["es", "en"] });
    expect(fresh.sideBLanguages).toEqual(["en", "es"]);
    expect(fresh).toMatchObject({ tapeId: null, format: "C-60", sideA: [], sideB: [] });
  });

  it("keeps the language of an entry through a replacement and a refresh", () => {
    const entry = (id: string, language: "es" | "en") => ({
      track: track(id),
      explainability_note: "n",
      origin: "live" as const,
      language,
    });
    const state = { ...initialTapeState, tapeId: "t", sideB: [entry("8", "es"), entry("9", "es")] };
    const replaced = tapeReducer(state, {
      type: "replaceSideBEntry",
      index: 0,
      trackId: "dz_8",
      entry: entry("20", "en"),
    });
    expect(replaced.sideB.map((e) => e.language)).toEqual(["en", "es"]);
    const refreshed = tapeReducer(replaced, { type: "refreshTracks", tapeId: "t", tracks: [track("9")] });
    expect(refreshed.sideB.map((e) => e.language)).toEqual(["en", "es"]);
  });

  it("does not count as a Side B edit for the editor's signature (it is a setting, not content)", () => {
    const state = tapeReducer(initialTapeState, { type: "setSideBLanguages", languages: ["ja"] });
    expect(stateSignature(state, DEFAULT_TAPE_DESIGN)).toBe(
      stateSignature(initialTapeState, DEFAULT_TAPE_DESIGN),
    );
  });
});
