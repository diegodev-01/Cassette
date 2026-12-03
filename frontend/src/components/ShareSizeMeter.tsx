import { useEffect, useMemo, useRef, useState } from "react";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import {
  measureShare,
  shareOverageHint,
  shareSizeState,
  type ShareOverageHint,
  type ShareSizeState,
} from "../share/measure";
import { isNfcSupported } from "../share/nfc";
import { currentBaseUrl, type Contact, type ShareableTape } from "../share/payload";

/** The meter reads the tape this long after the last change, not on every keystroke. */
export const SHARE_METER_DELAY_MS = 250;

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
function announcementFor(state: ShareSizeState, length: number, limit: number): string {
  switch (state) {
    case "ok":
      return "The tape fits in a share link again.";
    case "warning":
      return `The share link is nearly full: ${length} of ${limit} characters.`;
    case "over":
      return OVER_MESSAGE;
  }
}

interface ShareSizeMeterProps {
  /** The tape on screen. `null` when it has no Side A track, so there is nothing to measure. */
  tape: ShareableTape | null;
  /** The checked contact, or `undefined` for none. */
  contact?: Contact;
  /** The address the link points to. Defaults to this page without its fragment. */
  baseUrl?: string;
}

const TONE: Record<ShareSizeState, { text: string; bar: string; icon: string }> = {
  ok: { text: "text-stone-300", bar: "bg-amber-500", icon: "✓" },
  warning: { text: "text-amber-300", bar: "bg-amber-300", icon: "⚠" },
  over: { text: "text-red-300", bar: "bg-red-400", icon: "✖" },
};

/**
 * Early feedback on how big the share link of the tape is, next to the tape. Feedback only:
 * it never blocks editing, and the Share panel keeps its refusal. The state is told in words and
 * an icon as well as colour, and a polite live region speaks only when the state changes.
 */
export function ShareSizeMeter({ tape, contact, baseUrl }: ShareSizeMeterProps) {
  const base = baseUrl ?? currentBaseUrl();
  const input = useMemo(() => ({ tape, contact, base }), [tape, contact, base]);
  const settled = useDebouncedValue(input, SHARE_METER_DELAY_MS);

  const reading = useMemo(() => {
    if (!settled.tape) return null;
    const measure = measureShare(settled.tape, settled.contact, settled.base);
    const state = shareSizeState(measure);
    const hint =
      state === "over" ? shareOverageHint(settled.tape, settled.contact, settled.base) : null;
    return { measure, state, hint };
  }, [settled]);

  const state = reading?.state ?? null;
  const length = reading?.measure.length ?? 0;
  const limit = reading?.measure.limit ?? 0;

  // Announce a change of state, but not the first state and not a change that keeps the state.
  const previous = useRef<ShareSizeState | null>(null);
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    const before = previous.current;
    previous.current = state;
    if (state === null) {
      setAnnouncement("");
    } else if (before !== null && before !== state) {
      setAnnouncement(announcementFor(state, length, limit));
    }
    // `length` and `limit` only fill in the text. A new length alone must not announce.
  }, [state]);

  return (
    <div className="flex flex-col gap-1 font-mono text-sm">
      {reading && state && (
        <div role="group" aria-label="Share size" data-state={state} className={`flex flex-col gap-1 ${TONE[state].text}`}>
          <p>
            <span aria-hidden="true">{TONE[state].icon} </span>
            Shareable link: {length} / {limit}
            {state === "warning" && " (nearly full)"}
          </p>
          <div aria-hidden="true" className="h-2 overflow-hidden rounded bg-stone-700">
            <div
              className={`h-full ${TONE[state].bar}`}
              style={{ width: `${Math.min(100, Math.round((length / limit) * 100))}%` }}
            />
          </div>
          {state === "over" && (
            <>
              <p>{OVER_MESSAGE}</p>
              {reading.hint && <p className="text-xs">{OVERAGE_HINTS[reading.hint]}</p>}
            </>
          )}
          {isNfcSupported() && (
            <p className="text-xs">NFC tag: {reading.measure.nfcOk ? "fits" : "too big"}</p>
          )}
        </div>
      )}
      {/* Always in the page, so a change of its text is announced. Quiet until the state changes. */}
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
