import type { SideId } from "../../player/types";

/** The cassette turns over in this long. Keep in step with `--duration-flip` in styles/deck.css. */
export const FLIP_DURATION_MS = 650;
/** Halfway, the cassette is edge-on: the side swaps and the click sounds. */
export const FLIP_MIDPOINT_MS = FLIP_DURATION_MS / 2;

/**
 * The drawing of the flip, as a small state machine. The deck itself switches side at once (the
 * engine is not touched by this): this only follows it with an animation.
 *
 * - `idle`: nothing is turning. `side` is the side the label shows.
 * - `flipping`: the cassette turns from `from` to `to`. `swapped` turns true at the midpoint, when
 *   the label side changes. `queued` holds the side of one more flip requested in the meantime.
 *   Only the last request is kept, so any number of quick flips leaves at most one more turn.
 */
export type FlipState =
  | {
      phase: "idle";
      side: SideId;
      /** How many turns have run, so the next one gets a new id. */
      flips: number;
    }
  | {
      phase: "flipping";
      /** Counts flips, so a timer can tell one flip from the next. */
      id: number;
      from: SideId;
      to: SideId;
      swapped: boolean;
      queued: SideId | null;
    };

export type FlipEvent =
  /** The deck is on `side` now. `animate: false` swaps at once (reduced motion). */
  | { type: "target"; side: SideId; animate: boolean }
  | { type: "midpoint"; id: number }
  | { type: "end"; id: number };

export const idleFlip = (side: SideId, flips = 0): FlipState => ({ phase: "idle", side, flips });

/** The side the label shows right now: it changes at the midpoint of a turn. */
export function shownSide(state: FlipState): SideId {
  if (state.phase === "idle") return state.side;
  return state.swapped ? state.to : state.from;
}

/** The side the cassette ends on, once every queued turn has run. */
export function finalSide(state: FlipState): SideId {
  if (state.phase === "idle") return state.side;
  return state.queued ?? state.to;
}

export function flipReducer(state: FlipState, event: FlipEvent): FlipState {
  switch (event.type) {
    case "target": {
      if (!event.animate) {
        // Reduced motion: no turn. Swap at once, and drop a turn that was running.
        if (state.phase === "idle" && state.side === event.side) return state;
        return idleFlip(event.side, state.phase === "idle" ? state.flips : state.id);
      }
      if (state.phase === "idle") {
        if (state.side === event.side) return state;
        return {
          phase: "flipping",
          id: state.flips + 1,
          from: state.side,
          to: event.side,
          swapped: false,
          queued: null,
        };
      }
      // Another request while turning: aim for the last one. One equal to where this turn ends needs no more turns.
      const queued = event.side === state.to ? null : event.side;
      return queued === state.queued ? state : { ...state, queued };
    }
    case "midpoint":
      if (state.phase !== "flipping" || state.id !== event.id || state.swapped) return state;
      return { ...state, swapped: true };
    case "end": {
      if (state.phase !== "flipping" || state.id !== event.id) return state;
      if (state.queued !== null && state.queued !== state.to) {
        return {
          phase: "flipping",
          id: state.id + 1,
          from: state.to,
          to: state.queued,
          swapped: false,
          queued: null,
        };
      }
      return idleFlip(state.to, state.id);
    }
  }
}
