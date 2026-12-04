import type { Track } from "../types/track";

/**
 * A small pill next to the source badge for a track whose `audio_features` are known, so the Side B
 * engine can read its mood. It shows nothing when the features are null. The visible text is
 * "Mood data"; screen readers hear "Has mood data".
 */
export function MoodDataBadge({ track }: { track: Pick<Track, "audio_features"> }) {
  // `== null` also covers tracks cached before the field existed.
  if (track.audio_features == null) return null;
  return (
    <span className="ml-1 rounded border border-stone-600 px-1 py-0.5 text-stone-400">
      <span aria-hidden="true">Mood data</span>
      <span className="sr-only">Has mood data</span>
    </span>
  );
}
