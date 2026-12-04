import type { Track } from "../types/track";

/** Length of the previews that Deezer and iTunes serve. */
export const PREVIEW_LENGTH_SEC = 30;

/**
 * How long a track plays. It is `measured` (the element's `duration`) once known. Before that
 * it is 30s for a preview and `duration_sec` otherwise. Reels and counters use this, not
 * `duration_sec`.
 */
export function playableLength(track: Track, measured?: number | null): number {
  if (typeof measured === "number" && Number.isFinite(measured) && measured > 0) return measured;
  return track.playback.type === "preview" ? PREVIEW_LENGTH_SEC : track.duration_sec;
}

export function isPreviewTrack(track: Track): boolean {
  return track.playback.type === "preview";
}
