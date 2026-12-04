import type { Track } from "../types/track";

/** Per-side capacity in seconds: C-60 = 30 min/side, C-90 = 45 min/side. */
export const TAPE_FORMATS = {
  "C-60": 1800,
  "C-90": 2700,
} as const;

export type TapeFormat = keyof typeof TAPE_FORMATS;

export const TAPE_FORMAT_IDS = Object.keys(TAPE_FORMATS) as TapeFormat[];

export type AddTrackRejection = "over_capacity" | "duplicate";

export type AddTrackCheck = { ok: true } | { ok: false; reason: AddTrackRejection };

export function sideCapacitySeconds(format: TapeFormat): number {
  return TAPE_FORMATS[format];
}

/** Total time of a side. Always the full `duration_sec`, never the preview length. */
export function usedSeconds(tracks: readonly Track[]): number {
  return tracks.reduce((total, track) => total + track.duration_sec, 0);
}

/** Time left on a side. Never negative. */
export function remainingSeconds(format: TapeFormat, tracks: readonly Track[]): number {
  return Math.max(0, sideCapacitySeconds(format) - usedSeconds(tracks));
}

/**
 * A track can be added to `tracks` (Side A) if it is not on either side of the tape and its full
 * length fits the remaining time. `otherSide` (Side B) counts for the duplicate check only,
 * because each side has its own capacity.
 */
export function canAddTrack(
  format: TapeFormat,
  tracks: readonly Track[],
  track: Track,
  otherSide: readonly Track[] = [],
): AddTrackCheck {
  const onTape = (existing: Track) => existing.track_id === track.track_id;
  if (tracks.some(onTape) || otherSide.some(onTape)) {
    return { ok: false, reason: "duplicate" };
  }
  if (track.duration_sec > remainingSeconds(format, tracks)) {
    return { ok: false, reason: "over_capacity" };
  }
  return { ok: true };
}

/**
 * A format change is allowed only if each side still fits in the new capacity. Side B is
 * optional, so it defaults to empty.
 */
export function canChangeFormat(
  newFormat: TapeFormat,
  sideA: readonly Track[],
  sideB: readonly Track[] = [],
): boolean {
  const capacity = sideCapacitySeconds(newFormat);
  return usedSeconds(sideA) <= capacity && usedSeconds(sideB) <= capacity;
}
