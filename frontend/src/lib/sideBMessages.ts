import type { FallbackReason, Intent, ProfileMatch, SideBReason } from "../types/sideB";

export const INTENT_OPTIONS: readonly { value: Intent; label: string; description: string }[] = [
  {
    value: "SAME_VIBE",
    label: "Same Vibe",
    description: "Songs with a mood close to your Side A.",
  },
  {
    value: "DEEP_CUT_DISCOVERY",
    label: "Deep Cut Discovery",
    description: "A similar mood, from artists that are not on your Side A.",
  },
  {
    value: "PLOT_TWIST",
    label: "Plot Twist",
    description: "Keeps the energy but flips the mood.",
  },
];

export const SIDE_B_REASON_MESSAGES: Record<SideBReason, string> = {
  insufficient_audio_features:
    "We couldn't use these Side A tracks to build a mood profile — try adding a different track.",
  dataset_unavailable: "Recommendations are offline right now.",
  no_candidates:
    "Nothing in the catalog matches that intent for this Side A — try another intent.",
  no_playable_matches:
    "We found matches but none can be played right now — try again later.",
};

/** The request failed: the network is down or the backend answered with an error. */
export const SIDE_B_UNAVAILABLE_MESSAGE = "Side B is unavailable right now. Try again in a moment.";

/** An empty result with no reason. The backend should not send it. */
export const SIDE_B_EMPTY_MESSAGE = "We couldn't build a Side B this time. Try another intent.";

export function sideBReasonMessage(reason: SideBReason | null): string {
  return reason ? SIDE_B_REASON_MESSAGES[reason] : SIDE_B_EMPTY_MESSAGE;
}

/** Shown when no Side A track had any mood info, so the profile is the catalog average. */
export const SIDE_B_GENERAL_MIX_MESSAGE =
  "We didn't have mood info for these tracks, so this Side B is a general mix — add a track marked “Mood data” to steer it.";

const tracks = (count: number) => `${count} ${count === 1 ? "track" : "tracks"}`;

/**
 * The neutral line under a generated Side B that says where the mood profile came from.
 * - Every track came from the catalog: no line.
 * - Some were estimated from artist or genre info: "Mood profile: 2 tracks from our catalog, 3
 *   estimated from artist/genre info."
 * - Nothing was known about any track: the general mix line.
 * Tracks that only fell back to the catalog average are not counted as estimated here: they do not
 * shape the profile as soon as one other track does.
 */
export function profileMatchMessage({ exact, estimated, estimated_by }: ProfileMatch): string | null {
  if (estimated <= 0) return null;
  const informed = estimated_by.artist + estimated_by.genre;
  if (exact <= 0 && informed <= 0) return SIDE_B_GENERAL_MIX_MESSAGE;

  const parts: string[] = [];
  if (exact > 0) parts.push(`${tracks(exact)} from our catalog`);
  if (informed > 0) {
    parts.push(
      exact > 0
        ? `${informed} estimated from artist/genre info`
        : `${tracks(informed)} estimated from artist/genre info`,
    );
  }
  if (estimated_by.default > 0) parts.push(`${estimated_by.default} without mood info (not used)`);
  return `Mood profile: ${parts.join(", ")}.`;
}

/** Shown when live search found few tracks and the mood catalog topped up the rest. */
export const SIDE_B_TOO_FEW_LIVE_MESSAGE =
  "Live search found only a few tracks, so we topped up from our mood catalog.";

/** Shown when live search was slow, busy or failed, so the catalog supplied the tracks. */
export const SIDE_B_LIVE_SLOW_MESSAGE =
  "Live search was slow or busy, so these come from our mood catalog.";

/**
 * The neutral line under a Side B that has catalog picks, by why the catalog filled in. It is
 * never an error. `none` and `live_disabled` have no line: nothing went wrong, or live search is
 * simply off.
 */
export function fallbackMessage(reason: FallbackReason): string | null {
  switch (reason) {
    case "too_few_live":
      return SIDE_B_TOO_FEW_LIVE_MESSAGE;
    case "live_timeout":
    case "live_rate_limited":
    case "live_error":
      return SIDE_B_LIVE_SLOW_MESSAGE;
    case "none":
    case "live_disabled":
      return null;
  }
}

/** Shown when the language selection was changed after Side B was generated. */
export const SIDE_B_LANGUAGE_HINT = "Language change applies next time you generate.";

/** Shown when tracks outside the chosen languages were needed to fill the side. Never an error. */
export const SIDE_B_LANGUAGE_FALLBACK_MESSAGE =
  "Not enough tracks in your chosen languages, so a few others were added.";

/** Row message: the backend found no other track that fits in place of this one. */
export const SIDE_B_NO_REPLACEMENT_MESSAGE = "No other track fits here right now.";

/** Row message: the replace request failed (offline, or the backend answered with an error). */
export const SIDE_B_REPLACE_FAILED_MESSAGE =
  "Couldn't replace this track right now. Try again in a moment.";

/** Why the replace button of the track that is playing is disabled. */
export const SIDE_B_REPLACE_PLAYING_REASON = "Playing — pause to replace";

/** Shown (to screen readers) on a replace button while another track is being replaced. */
export const SIDE_B_REPLACE_BUSY_REASON = "Another track is being replaced";

/** Shown (to screen readers) on a replace button while Side B is being generated. */
export const SIDE_B_GENERATING_REASON = "Side B is being generated";

/** Why the play button of a track that cannot play is disabled. */
export const SIDE_B_PLAY_UNAVAILABLE_REASON = "Unavailable — this track can't be played right now";

/** Why every play button is disabled while the browser is offline. */
export const SIDE_B_PLAY_OFFLINE_REASON = "Offline — playback needs a connection";
