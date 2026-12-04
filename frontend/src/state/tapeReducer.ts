import { canAddTrack, canChangeFormat, type TapeFormat } from "../domain/tape";
import { normalizeLanguages } from "../domain/language";
import type { LanguageCode, SideBEntry } from "../types/sideB";
import type { Track } from "../types/track";

export interface TapeState {
  /** Id of the saved tape being edited, or `null` for a tape that was never saved. */
  tapeId: string | null;
  format: TapeFormat;
  sideA: Track[];
  /** An empty list means the tape has no Side B. */
  sideB: SideBEntry[];
  /**
   * The `track_id` list of Side A, in order, that Side B was generated (or loaded) for. `null`
   * when there is no Side B. It lives only in memory and is not saved.
   */
  sideBBasis: string[] | null;
  /** The languages Side B is restricted to, in display order. Empty means any language. */
  sideBLanguages: LanguageCode[];
}

export type TapeAction =
  | { type: "setFormat"; format: TapeFormat }
  | { type: "addTrack"; track: Track }
  | { type: "removeTrack"; trackId: string }
  | { type: "reorderTrack"; from: number; to: number }
  /** Replaces Side B with generated entries. An empty list clears it. */
  | { type: "setSideB"; entries: SideBEntry[] }
  | { type: "clearSideB" }
  /** Sets the language selection of Side B (no repeats, any order). It never touches Side B. */
  | { type: "setSideBLanguages"; languages: readonly LanguageCode[] }
  /**
   * Swaps the Side B entry at `index` for `entry`, in place. Ignored unless the entry at `index`
   * is still the track `trackId` (Side B changed while the replacement was being fetched), and
   * unless the new track is not already on Side B.
   */
  | { type: "replaceSideBEntry"; index: number; trackId: string; entry: SideBEntry }
  /** Replaces the whole tape with a saved one, or with an unsaved one when `tapeId` is `null`. */
  | {
      type: "loadTape";
      tapeId: string | null;
      format: TapeFormat;
      sideA: Track[];
      sideB: SideBEntry[];
      /** Absent for a tape saved before the selection existed: any language. */
      sideBLanguages?: readonly LanguageCode[];
    }
  /** The tape was written to storage under this id. */
  | { type: "markSaved"; tapeId: string }
  /**
   * Starts a blank tape: no tracks, no Side B, no `tapeId`, C-60. `sideBLanguages` is the default
   * selection for the new tape (the last used one), any language when absent.
   */
  | { type: "resetTape"; sideBLanguages?: readonly LanguageCode[] }
  /** The edited tape is no longer in storage (it was deleted). */
  | { type: "detachTape"; tapeId: string }
  /** Swaps in freshly resolved tracks (new `playback`). Ignored if another tape is open now. */
  | { type: "refreshTracks"; tapeId: string; tracks: Track[] };

export const initialTapeState: TapeState = {
  tapeId: null,
  format: "C-60",
  sideA: [],
  sideB: [],
  sideBBasis: null,
  sideBLanguages: [],
};

const sideAIds = (sideA: readonly Track[]): string[] => sideA.map((track) => track.track_id);

/** Side B exists and Side A is no longer what it was generated for (tracks added, removed or reordered). */
export function isSideBStale(state: TapeState): boolean {
  if (state.sideB.length === 0 || state.sideBBasis === null) return false;
  const current = sideAIds(state.sideA);
  return (
    current.length !== state.sideBBasis.length ||
    current.some((id, index) => id !== state.sideBBasis?.[index])
  );
}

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
      const sideBTracks = state.sideB.map((entry) => entry.track);
      if (!canChangeFormat(action.format, state.sideA, sideBTracks)) return state;
      return { ...state, format: action.format };
    }
    case "addTrack": {
      const sideB = state.sideB.map((entry) => entry.track);
      if (!canAddTrack(state.format, state.sideA, action.track, sideB).ok) return state;
      return { ...state, sideA: [...state.sideA, action.track] };
    }
    case "removeTrack": {
      if (!state.sideA.some((track) => track.track_id === action.trackId)) return state;
      return {
        ...state,
        sideA: state.sideA.filter((track) => track.track_id !== action.trackId),
      };
    }
    case "setSideB": {
      if (action.entries.length === 0 && state.sideB.length === 0) return state;
      return {
        ...state,
        sideB: action.entries,
        sideBBasis: action.entries.length === 0 ? null : sideAIds(state.sideA),
      };
    }
    case "replaceSideBEntry": {
      const { index, trackId, entry } = action;
      if (!isIndex(index, state.sideB.length) || state.sideB[index].track.track_id !== trackId) {
        return state;
      }
      const incoming = entry.track.track_id;
      if (state.sideB.some((other, i) => i !== index && other.track.track_id === incoming)) {
        return state;
      }
      const sideB = [...state.sideB];
      sideB[index] = entry;
      return { ...state, sideB };
    }
    case "clearSideB": {
      return state.sideB.length === 0 ? state : { ...state, sideB: [], sideBBasis: null };
    }
    case "setSideBLanguages": {
      const languages = normalizeLanguages(action.languages);
      const same =
        languages.length === state.sideBLanguages.length &&
        languages.every((code, index) => code === state.sideBLanguages[index]);
      return same ? state : { ...state, sideBLanguages: languages };
    }
    case "resetTape": {
      const languages = normalizeLanguages(action.sideBLanguages ?? []);
      return languages.length === 0 ? initialTapeState : { ...initialTapeState, sideBLanguages: languages };
    }
    case "loadTape": {
      return {
        tapeId: action.tapeId,
        format: action.format,
        sideA: action.sideA,
        sideB: action.sideB,
        // A saved tape is taken as in sync: the hint is about edits made after loading.
        sideBBasis: action.sideB.length === 0 ? null : sideAIds(action.sideA),
        sideBLanguages: normalizeLanguages(action.sideBLanguages ?? []),
      };
    }
    case "markSaved": {
      return state.tapeId === action.tapeId ? state : { ...state, tapeId: action.tapeId };
    }
    case "detachTape": {
      return state.tapeId === action.tapeId ? { ...state, tapeId: null } : state;
    }
    case "refreshTracks": {
      if (state.tapeId !== action.tapeId) return state;
      const fresh = new Map(action.tracks.map((track) => [track.track_id, track]));
      const swap = (track: Track) => fresh.get(track.track_id) ?? track;
      return {
        ...state,
        sideA: state.sideA.map(swap),
        sideB: state.sideB.map((entry) => ({ ...entry, track: swap(entry.track) })),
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
