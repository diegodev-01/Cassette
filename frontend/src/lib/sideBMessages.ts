import type { Intent, SideBReason } from "../types/sideB";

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
    "None of your Side A tracks are in our mood catalog yet — pick tracks marked “Mood data” and try again.",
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
