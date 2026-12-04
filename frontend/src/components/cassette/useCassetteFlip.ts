import { useEffect, useReducer, useRef } from "react";
import type { SideId } from "../../player/types";
import {
  FLIP_DURATION_MS,
  FLIP_MIDPOINT_MS,
  flipReducer,
  idleFlip,
  shownSide,
  type FlipState,
} from "./flip";

export interface CassetteFlip {
  state: FlipState;
  /** The side the label shows now. */
  shown: SideId;
  flipping: boolean;
}

/**
 * Follows the side of the deck with the turn-over animation of the cassette (see `flip.ts`).
 * It only reads `target`: the deck has already switched side, so the audio never waits for it.
 * `onMidpoint` runs when the cassette is edge-on (the click). With `reduced` motion there is no
 * turn: the side swaps at once and no timer runs.
 */
export function useCassetteFlip(
  target: SideId | undefined,
  reduced: boolean,
  onMidpoint?: () => void,
): CassetteFlip {
  const [state, dispatch] = useReducer(flipReducer, target ?? "A", idleFlip);
  const onMidpointRef = useRef(onMidpoint);
  onMidpointRef.current = onMidpoint;

  useEffect(() => {
    if (target) dispatch({ type: "target", side: target, animate: !reduced });
  }, [target, reduced]);

  const flipId = state.phase === "flipping" ? state.id : 0;
  useEffect(() => {
    if (flipId === 0) return;
    const midpoint = window.setTimeout(() => {
      dispatch({ type: "midpoint", id: flipId });
      onMidpointRef.current?.();
    }, FLIP_MIDPOINT_MS);
    const end = window.setTimeout(() => dispatch({ type: "end", id: flipId }), FLIP_DURATION_MS);
    return () => {
      window.clearTimeout(midpoint);
      window.clearTimeout(end);
    };
  }, [flipId]);

  return { state, shown: shownSide(state), flipping: state.phase === "flipping" };
}
