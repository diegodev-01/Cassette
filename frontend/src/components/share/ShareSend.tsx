import { useState } from "react";
import type { TapeDesign } from "../../domain/design";
import {
  QUICK_LINKS_PRIVACY_NOTE,
  quickLinks,
  shareMessage,
  shareTitle,
} from "../../lib/shareText";

export const NATIVE_SHARE_FAILED_MESSAGE = "Couldn't open the share sheet. Copy the link instead.";

interface ShareSendProps {
  /** The share URL, or `null` when there is none (every action is then disabled). */
  url: string | null;
  design: TapeDesign;
  /** Id of the text that says why there is no link. The disabled actions point to it. */
  blockedReasonId?: string;
}

const BUTTON =
  "rounded border border-stone-600 px-3 py-1 font-mono text-sm text-stone-300 hover:border-amber-400 hover:text-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 disabled:cursor-not-allowed disabled:border-stone-700 disabled:text-stone-500";

const PRIVACY_NOTE_ID = "share-privacy-note";

/** A dismissed share sheet rejects with an `AbortError`. Compared by name, as it can come from another realm. */
function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";
}

/** The Web Share API is there (mobile browsers, Safari, Edge). Checked on every render. */
function canShareNatively(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.share === "function";
}

/**
 * Ways to send the link to someone: the system share sheet where the browser has one, and
 * links that open a mail or messaging app. Those apps receive the whole link, so a note says so
 * right above them.
 */
export function ShareSend({ url, design, blockedReasonId }: ShareSendProps) {
  const [failure, setFailure] = useState<{ url: string } | null>(null);
  const blocked = url === null;
  const describedBy = blocked ? blockedReasonId : undefined;

  const nativeShare = async () => {
    if (url === null) return;
    setFailure(null);
    try {
      await navigator.share({ title: shareTitle(design), text: shareMessage(design), url });
    } catch (error) {
      // Closing the share sheet is not an error.
      if (isAbortError(error)) return;
      setFailure({ url });
    }
  };

  const links = url === null ? null : quickLinks(url, shareTitle(design), shareMessage(design));
  const showFailure = failure !== null && failure.url === url;

  return (
    <div className="flex flex-col gap-3">
      {canShareNatively() && (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            disabled={blocked}
            aria-describedby={describedBy}
            onClick={() => void nativeShare()}
            className={`${BUTTON} w-fit`}
          >
            Share…
          </button>
          {showFailure && (
            <p role="status" className="font-mono text-sm text-amber-300">
              {NATIVE_SHARE_FAILED_MESSAGE}
            </p>
          )}
        </div>
      )}

      <p id={PRIVACY_NOTE_ID} className="font-mono text-xs text-amber-300">
        {QUICK_LINKS_PRIVACY_NOTE}
      </p>
      <ul aria-label="Send through another app" className="flex flex-wrap gap-2">
        {links === null
          ? PLACEHOLDER_LINKS.map((link) => (
              <li key={link.id}>
                <button type="button" disabled aria-describedby={describedBy} className={BUTTON}>
                  {link.label}
                </button>
              </li>
            ))
          : links.map((link) => (
              <li key={link.id}>
                <a
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-describedby={PRIVACY_NOTE_ID}
                  className={`${BUTTON} inline-block`}
                >
                  {link.label}
                </a>
              </li>
            ))}
      </ul>
    </div>
  );
}

/** The four apps, for the disabled state. They have no link without a share URL. */
const PLACEHOLDER_LINKS = [
  { id: "email", label: "Email" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "telegram", label: "Telegram" },
  { id: "x", label: "X" },
] as const;
