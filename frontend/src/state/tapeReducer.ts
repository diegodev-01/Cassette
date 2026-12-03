import { canAddTrack, canChangeFormat, type TapeFormat } from "../domain/tape";
import type { Track } from "../types/track";

export interface TapeState {
  format: TapeFormat;
  sideA: Track[];
}

export type TapeAction =
  | { type: "setFormat"; format: TapeFormat }
  | { type: "addTrack"; track: Track }
  | { type: "removeTrack"; trackId: string }
  | { type: "reorderTrack"; from: number; to: number };

export const initialTapeState: TapeState = { format: "C-60", sideA: [] };

function isIndex(value: number, length: number): boolean {
  return Number.isInteger(value) && value >= 0 && value < length;
}

/**
 * Enforces the same rules as the UI. An invalid action returns the same state
 * object, so React skips the re-render.
 */
export function tapeReducer(state: TapeState, action: TapeAction): TapeState {
  switch (action.type) {
    case "setFormat": {
      if (action.format === state.format) return state;
      if (!canChangeFormat(action.format, state.sideA)) return state;
      return { ...state, format: action.format };
    }
    case "addTrack": {
      if (!canAddTrack(state.format, state.sideA, action.track).ok) return state;
      return { ...state, sideA: [...state.sideA, action.track] };
    }
    case "removeTrack": {
      if (!state.sideA.some((track) => track.track_id === action.trackId)) return state;
      return {
        ...state,
        sideA: state.sideA.filter((track) => track.track_id !== action.trackId),
      };
    }
    case "reorderTrack": {
      const { from, to } = action;
      const length = state.sideA.length;
      if (from === to || !isIndex(from, length) || !isIndex(to, length)) return state;
      const next = [...state.sideA];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return { ...state, sideA: next };
    }
  }
}
