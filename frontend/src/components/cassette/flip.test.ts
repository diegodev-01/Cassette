import { describe, expect, it } from "vitest";
import {
  FLIP_DURATION_MS,
  FLIP_MIDPOINT_MS,
  finalSide,
  flipReducer,
  idleFlip,
  shownSide,
  type FlipEvent,
  type FlipState,
} from "./flip";

const run = (state: FlipState, ...events: FlipEvent[]) => events.reduce(flipReducer, state);

describe("flip timings", () => {
  it("turns in about 650 ms, with the midpoint halfway", () => {
    expect(FLIP_DURATION_MS).toBe(650);
    expect(FLIP_MIDPOINT_MS).toBe(325);
  });
});

describe("flipReducer", () => {
  it("stays idle when the deck is already on the side the label shows", () => {
    const idle = idleFlip("A");
    expect(flipReducer(idle, { type: "target", side: "A", animate: true })).toBe(idle);
  });

  it("starts a turn when the deck goes to the other side", () => {
    const state = flipReducer(idleFlip("A"), { type: "target", side: "B", animate: true });
    expect(state).toMatchObject({ phase: "flipping", from: "A", to: "B", swapped: false, queued: null });
    expect(shownSide(state)).toBe("A");
  });

  it("swaps the shown side at the midpoint, and ends on the new side", () => {
    let state = flipReducer(idleFlip("A"), { type: "target", side: "B", animate: true });
    const id = state.phase === "flipping" ? state.id : -1;

    state = flipReducer(state, { type: "midpoint", id });
    expect(shownSide(state)).toBe("B");
    expect(state.phase).toBe("flipping");

    state = flipReducer(state, { type: "end", id });
    expect(state).toMatchObject({ phase: "idle", side: "B" });
  });

  it("ignores the midpoint or the end of a turn that is not the current one", () => {
    const state = flipReducer(idleFlip("A"), { type: "target", side: "B", animate: true });
    expect(flipReducer(state, { type: "midpoint", id: 999 })).toBe(state);
    expect(flipReducer(state, { type: "end", id: 999 })).toBe(state);
    expect(flipReducer(idleFlip("A"), { type: "end", id: 1 })).toEqual(idleFlip("A"));
    expect(flipReducer(idleFlip("A"), { type: "midpoint", id: 1 })).toEqual(idleFlip("A"));
  });

  it("swaps only once at the midpoint", () => {
    const flipping = flipReducer(idleFlip("A"), { type: "target", side: "B", animate: true });
    const id = flipping.phase === "flipping" ? flipping.id : -1;
    const once = flipReducer(flipping, { type: "midpoint", id });
    expect(flipReducer(once, { type: "midpoint", id })).toBe(once);
  });

  describe("rapid repeated flips", () => {
    const start = flipReducer(idleFlip("A"), { type: "target", side: "B", animate: true });

    it("queues a request to go back, and runs it when the turn ends", () => {
      const queued = flipReducer(start, { type: "target", side: "A", animate: true });
      expect(queued).toMatchObject({ phase: "flipping", queued: "A" });
      expect(finalSide(queued)).toBe("A");

      const id = queued.phase === "flipping" ? queued.id : -1;
      const next = flipReducer(queued, { type: "end", id });
      expect(next).toMatchObject({ phase: "flipping", from: "B", to: "A", swapped: false, queued: null });
      if (next.phase === "flipping") expect(next.id).not.toBe(id);
    });

    it("drops the queued turn when a later request goes back to where this turn ends", () => {
      const state = run(
        start,
        { type: "target", side: "A", animate: true },
        { type: "target", side: "B", animate: true },
      );
      expect(state).toMatchObject({ phase: "flipping", to: "B", queued: null });
      const id = state.phase === "flipping" ? state.id : -1;
      expect(flipReducer(state, { type: "end", id })).toMatchObject({ phase: "idle", side: "B" });
    });

    it("keeps at most one queued turn, however many requests come in", () => {
      let state: FlipState = start;
      for (let i = 0; i < 25; i += 1) {
        state = flipReducer(state, { type: "target", side: i % 2 === 0 ? "A" : "B", animate: true });
      }
      // The last request (index 24) was A.
      expect(state).toMatchObject({ phase: "flipping", to: "B", queued: "A" });
      expect(finalSide(state)).toBe("A");
    });

    it("always ends on the side of the last request, after the queued turn has run", () => {
      const state = run(start, { type: "target", side: "A", animate: true });
      const first = state.phase === "flipping" ? state.id : -1;
      const second = flipReducer(state, { type: "end", id: first });
      const id = second.phase === "flipping" ? second.id : -1;
      expect(flipReducer(flipReducer(second, { type: "midpoint", id }), { type: "end", id })).toMatchObject({
        phase: "idle",
        side: "A",
      });
    });
  });

  describe("without animation (reduced motion)", () => {
    it("swaps at once", () => {
      expect(flipReducer(idleFlip("A"), { type: "target", side: "B", animate: false })).toMatchObject({
        phase: "idle",
        side: "B",
      });
    });

    it("snaps a turn in progress to the requested side, dropping the queue", () => {
      const turning = run(
        idleFlip("A"),
        { type: "target", side: "B", animate: true },
        { type: "target", side: "A", animate: true },
      );
      const snapped = flipReducer(turning, { type: "target", side: "B", animate: false });
      expect(snapped).toMatchObject({ phase: "idle", side: "B" });
    });

    it("does nothing when the side is the same", () => {
      const idle = idleFlip("B");
      expect(flipReducer(idle, { type: "target", side: "B", animate: false })).toBe(idle);
    });

    it("keeps counting turns after a snap, so a late timer of the old turn cannot touch the next one", () => {
      const turning = flipReducer(idleFlip("A"), { type: "target", side: "B", animate: true });
      const oldId = turning.phase === "flipping" ? turning.id : -1;
      const snapped = flipReducer(turning, { type: "target", side: "A", animate: false });
      const again = flipReducer(snapped, { type: "target", side: "B", animate: true });
      expect(again.phase === "flipping" && again.id).toBeGreaterThan(oldId);
      expect(flipReducer(again, { type: "end", id: oldId })).toBe(again);
    });
  });
});
