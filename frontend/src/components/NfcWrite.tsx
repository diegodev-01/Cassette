import { useEffect, useRef, useState } from "react";
import {
  NFC_MAX_URL_BYTES,
  NFC_MESSAGES,
  isNfcSupported,
  nfcErrorMessage,
  urlByteLength,
} from "../share/nfc";

interface NfcWriteProps {
  /** The share URL. The caller renders this only when encoding succeeded. */
  url: string;
}

type Outcome = { url: string; kind: "success" | "error"; message: string };

const BUTTON =
  "rounded border border-stone-600 px-3 py-1 font-mono text-sm text-stone-300 hover:border-amber-400 hover:text-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 disabled:cursor-not-allowed disabled:border-stone-700 disabled:text-stone-400";

/**
 * "Write to NFC tag". Renders nothing where Web NFC is missing. The write starts inside the
 * click handler (Web NFC requires a user gesture), and "Cancel" aborts it through an
 * `AbortController`.
 */
export function NfcWrite({ url }: NfcWriteProps) {
  const [writing, setWriting] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const controller = useRef<AbortController | null>(null);

  // A write belongs to the URL it started with. When the link changes, or the panel goes away,
  // an unfinished write is cancelled so the tag does not get an old link.
  useEffect(() => {
    return () => controller.current?.abort();
  }, [url]);

  if (!isNfcSupported()) return null;

  const bytes = urlByteLength(url);
  const tooLong = bytes > NFC_MAX_URL_BYTES;

  const write = () => {
    if (tooLong || writing) return;
    const abort = new AbortController();
    controller.current = abort;
    setOutcome(null);
    setWriting(true);

    let pending: Promise<void>;
    try {
      // Started here, in the click, and not after an await.
      pending = new NDEFReader().write(
        { records: [{ recordType: "url", data: url }] },
        { signal: abort.signal },
      );
    } catch (error) {
      pending = Promise.reject(error);
    }

    pending.then(
      () => {
        if (controller.current !== abort) return;
        setWriting(false);
        setOutcome({ url, kind: "success", message: NFC_MESSAGES.success });
      },
      (error: unknown) => {
        if (controller.current !== abort) return;
        setWriting(false);
        setOutcome({ url, kind: "error", message: nfcErrorMessage(error) });
      },
    );
  };

  const shown = outcome && outcome.url === url ? outcome : null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={write}
          disabled={tooLong || writing}
          aria-describedby={tooLong ? "nfc-too-long" : undefined}
          className={BUTTON}
        >
          Write to NFC tag
        </button>
        {writing && (
          <button type="button" onClick={() => controller.current?.abort()} className={BUTTON}>
            Cancel
          </button>
        )}
      </div>
      {tooLong && (
        <p id="nfc-too-long" className="font-mono text-xs text-amber-300">
          This link is {bytes} bytes, and a standard NFC tag holds {NFC_MAX_URL_BYTES}. Remove some
          tracks or the contact info to write it to a tag.
        </p>
      )}
      <div role="status" className="font-mono text-sm text-stone-300">
        {writing && <p>{NFC_MESSAGES.writing}</p>}
        {!writing && shown && <p>{shown.message}</p>}
      </div>
    </div>
  );
}
