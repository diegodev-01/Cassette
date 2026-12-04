import { useEffect, useMemo, useRef, useState } from "react";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import {
  measureShare,
  shareOverageHint,
  shareSizeState,
  type ShareMeasure,
  type ShareOverageHint,
  type ShareSizeState,
} from "./measure";
import { encodeShareUrl, type Contact, type ShareableTape } from "./payload";
import { sizeAnnouncement } from "./shareMessages";

/** The size is read this long after the last change, not on every keystroke. */
export const SHARE_METER_DELAY_MS = 250;

export interface ShareSizeReading {
  measure: ShareMeasure;
  state: ShareSizeState;
  /** What would bring a tape that is too big under the limit, or `null`. */
  hint: ShareOverageHint | null;
  /** The share link, or `null` when the tape is too big or the contact is not valid. */
  url: string | null;
}

export interface ShareSize {
  /** `null` when there is no tape to measure. */
  reading: ShareSizeReading | null;
  /** What to say now. Changes only when the state does, and is empty until then. */
  announcement: string;
}

/**
 * How big the share link of the tape on screen is, read 250 ms after the last change. Feedback
 * only: it never blocks editing, and the Share panel keeps its refusal. `announcement` changes
 * only when the state changes (ok, warning, over), never for a new length in the same state,
 * and not for the first state shown.
 */
export function useShareSize(
  tape: ShareableTape | null,
  contact: Contact | undefined,
  base: string,
): ShareSize {
  const input = useMemo(() => ({ tape, contact, base }), [tape, contact, base]);
  const settled = useDebouncedValue(input, SHARE_METER_DELAY_MS);

  const reading = useMemo<ShareSizeReading | null>(() => {
    if (!settled.tape) return null;
    const measure = measureShare(settled.tape, settled.contact, settled.base);
    const state = shareSizeState(measure);
    const hint =
      state === "over" ? shareOverageHint(settled.tape, settled.contact, settled.base) : null;
    const encoded = measure.ok ? encodeShareUrl(settled.tape, settled.contact, settled.base) : null;
    return { measure, state, hint, url: encoded?.ok ? encoded.url : null };
  }, [settled]);

  const state = reading?.state ?? null;
  const length = reading?.measure.length ?? 0;
  const limit = reading?.measure.limit ?? 0;

  const previous = useRef<ShareSizeState | null>(null);
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    const before = previous.current;
    previous.current = state;
    if (state === null) {
      setAnnouncement("");
    } else if (before !== null && before !== state) {
      setAnnouncement(sizeAnnouncement(state, length, limit));
    }
    // `length` and `limit` only fill in the text. A new length alone must not announce.
  }, [state]);

  return { reading, announcement };
}
