import { useCallback, useEffect, useRef, useState } from "react";
import { decodeSharePayload, hasShareFragment, type SharePayloadV1 } from "./payload";

export type SharedLink =
  | { kind: "valid"; id: number; payload: SharePayloadV1 }
  | { kind: "invalid"; id: number };

export interface UseSharedLinkResult {
  /** The share link the page was opened with, or `null`. */
  link: SharedLink | null;
  dismiss: () => void;
}

/**
 * Reads `#s=` when the app starts and on every `hashchange`. The fragment is removed from the
 * address with `history.replaceState` as soon as it has been read, so a reload or a copied
 * address does not carry the payload (which may hold contact data). The payload is never logged.
 * A fragment without `s=` is left alone.
 */
export function useSharedLink(): UseSharedLinkResult {
  const [link, setLink] = useState<SharedLink | null>(null);
  const sequence = useRef(0);

  useEffect(() => {
    const read = () => {
      const { hash, pathname, search } = window.location;
      if (!hasShareFragment(hash)) return;
      const payload = decodeSharePayload(hash);
      window.history.replaceState(window.history.state, "", `${pathname}${search}`);
      sequence.current += 1;
      const id = sequence.current;
      setLink(payload ? { kind: "valid", id, payload } : { kind: "invalid", id });
    };

    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  const dismiss = useCallback(() => setLink(null), []);
  return { link, dismiss };
}
