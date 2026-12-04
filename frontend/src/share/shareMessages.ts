import type { ShareOverageHint, ShareSizeState } from "./measure";

export const OVER_MESSAGE =
  "Too big to share — remove the contact info, shorten the labels, or remove tracks";

export const OVERAGE_HINTS: Record<ShareOverageHint, string> = {
  contact: "The contact info is the biggest part. Removing it would bring the link under the limit.",
  labels:
    "The labels and dedication are the biggest part. Clearing them would bring the link under the limit.",
  contact_and_labels:
    "Removing the contact info and clearing the labels and dedication would bring the link under the limit.",
  tracks:
    "The track list is the biggest part. Even with no contact info and no label text, the link is too big.",
};

/** What a screen reader hears when the state changes. Never on a change that keeps the state. */
export function sizeAnnouncement(state: ShareSizeState, length: number, limit: number): string {
  switch (state) {
    case "ok":
      return "The tape fits in a share link again.";
    case "warning":
      return `The share link is nearly full: ${length} of ${limit} characters.`;
    case "over":
      return OVER_MESSAGE;
  }
}
