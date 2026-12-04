import { useEffect, useRef, useState, type ComponentProps, type RefObject } from "react";
import type { OnShared } from "../../api/telemetry";
import { COPIED_MESSAGE, COPIED_RESET_MS, COPY_FAILED_MESSAGE, copyText } from "../../share/copy";
import { isNfcSupported } from "../../share/nfc";
import { currentBaseUrl, encodeShareUrl, type Contact, type ShareableTape } from "../../share/payload";
import type { ShareSizeState } from "../../share/measure";
import { OVERAGE_HINTS, OVER_MESSAGE } from "../../share/shareMessages";
import { useShareSize } from "../../share/useShareSize";

export const STATUS_LABELS = {
  ready: "Ready to share",
  over: "Too big to share",
  empty: "Add a track to share",
  contact: "Fix the contact info",
} as const;

export const EMPTY_REASON = "Add a track to Side A to share the tape.";
export const CONTACT_REASON = "Fix the contact info to get a link.";
const MOBILE_COPY_FAILED = "Couldn't copy automatically. Open Share to copy the link.";

const TONE: Record<ShareSizeState, string> = { ok: "✓", warning: "⚠", over: "✖" };

interface ShareBarProps {
  /** The tape on screen. `null` when it has no Side A track, so there is nothing to share. */
  tape: ShareableTape | null;
  /** The checked contact, or `undefined` for none. */
  contact?: Contact;
  /** The contact form holds a contact that is not valid. A link is not given until it is fixed. */
  contactInvalid?: boolean;
  /** The address the link points to. Defaults to this page without its fragment. */
  baseUrl?: string;
  /**
   * Mobile (below `md`): a strip of 28px or less with the LED and label, the size and Copy. The
   * link text and "Share…" are left out. Share lives in the bottom bar there.
   */
  mobile: boolean;
  onOpenShare: () => void;
  /** Called after the link was copied. */
  onShared?: OnShared;
  /** Gets "Share…", so focus can return to it when the modal closes. */
  shareButtonRef: RefObject<HTMLButtonElement | null>;
}

/** A button that is a hit area of at least 44px on touch and small screens, with its face drawn inside. */
function BarButton({ children, ...props }: ComponentProps<"button">) {
  return (
    <button type="button" className="ui-sharebar-btn" {...props}>
      <span className="ui-sharebar-btn-face">{children}</span>
    </button>
  );
}

/**
 * The share link bar (a landmark region, so its controls are not outside every landmark): a slim chassis strip under the header that divides it from the workspace.
 * From left to right: a status LED with its words, the link in VFD digits (not on mobile), the
 * size of the link against its 1000 character limit, "Copy link" and "Share…" (not on mobile,
 * where Share is in the bottom bar).
 *
 * A tape that is too big, empty or with a contact to fix disables Copy and says why in the label
 * and in a description of the button. "Share…" always opens the modal. The size is told in
 * words and an icon as well as colour. One polite live region speaks, and only for a change of
 * state (ok, warning, over) or a copy: never for a new length, and not for the first state shown.
 */
export function ShareBar({
  tape,
  contact,
  contactInvalid = false,
  baseUrl,
  mobile,
  onOpenShare,
  onShared,
  shareButtonRef,
}: ShareBarProps) {
  const base = baseUrl ?? currentBaseUrl();
  const { reading, announcement } = useShareSize(tape, contact, base);
  const state = reading?.state ?? null;

  // What the live region says: a size announcement, or the result of a copy.
  const [copyNote, setCopyNote] = useState<{ ok: boolean; text: string } | null>(null);
  const resetTimer = useRef<number | null>(null);
  const clearTimer = () => {
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    resetTimer.current = null;
  };
  useEffect(() => clearTimer, []);

  const blocked: "empty" | "contact" | "over" | null =
    tape === null ? "empty" : contactInvalid ? "contact" : state === "over" ? "over" : null;
  const label = blocked === null ? STATUS_LABELS.ready : STATUS_LABELS[blocked];
  const url = blocked === null ? (reading?.url ?? null) : null;
  const canCopy = url !== null;

  const copy = async () => {
    // Read the link again: the one on screen is from 250 ms ago.
    const fresh = tape && !contactInvalid ? encodeShareUrl(tape, contact, base) : null;
    if (!fresh?.ok) return;
    clearTimer();
    const copied = await copyText(fresh.url);
    setCopyNote(
      copied
        ? { ok: true, text: COPIED_MESSAGE }
        : { ok: false, text: mobile ? MOBILE_COPY_FAILED : COPY_FAILED_MESSAGE },
    );
    if (copied) {
      onShared?.("copy_bar");
      resetTimer.current = window.setTimeout(() => {
        resetTimer.current = null;
        setCopyNote(null);
      }, COPIED_RESET_MS);
    }
  };

  const message = copyNote?.text ?? announcement;
  const reason =
    blocked === "empty" ? EMPTY_REASON : blocked === "contact" ? CONTACT_REASON : null;
  const length = reading?.measure.length ?? 0;
  const limit = reading?.measure.limit ?? 0;
  const detailId = "share-bar-detail";
  const reasonId = "share-bar-reason";
  const readoutTitle =
    reading && state === "over"
      ? `${OVER_MESSAGE}${reading.hint ? `. ${OVERAGE_HINTS[reading.hint]}` : ""}`
      : undefined;

  return (
    <div
      role="region"
      aria-label="Share bar"
      data-variant={mobile ? "mobile" : "bar"}
      data-state={state ?? "empty"}
      className="ui-sharebar"
    >
      <span className="ui-sharebar-status" data-tone={blocked === "over" ? "over" : blocked ? "off" : state}>
        <span aria-hidden="true" className="ui-sharebar-led" />
        <span className="ui-sharebar-label">{label}</span>
      </span>

      {!mobile && (
        // The link as the VFD shows it: cut with an ellipsis, selectable, read by nobody. Copy
        // and the Share modal give it to everyone.
        <span
          aria-hidden="true"
          data-testid="share-bar-url"
          title={url ?? undefined}
          className="ui-sharebar-url"
        >
          {url ?? ""}
        </span>
      )}

      {reading && state && (
        <div
          role="group"
          aria-label="Share size"
          data-state={state}
          title={readoutTitle}
          className="ui-sharebar-size"
        >
          <span aria-hidden="true" data-testid="share-bar-readout">
            {TONE[state]} {length} / {limit}
          </span>
          <div id={detailId} className="sr-only">
            <p>
              Shareable link: {length} / {limit}
              {state === "warning" && " (nearly full)"}
            </p>
            {state === "over" && (
              <>
                <p>{OVER_MESSAGE}</p>
                {reading.hint && <p>{OVERAGE_HINTS[reading.hint]}</p>}
              </>
            )}
            {isNfcSupported() && <p>NFC tag: {reading.measure.nfcOk ? "fits" : "too big"}</p>}
          </div>
        </div>
      )}

      {reason && (
        <p id={reasonId} className="sr-only">
          {reason}
        </p>
      )}

      <BarButton
        disabled={!canCopy}
        aria-describedby={blocked === "over" ? detailId : reason ? reasonId : undefined}
        onClick={() => void copy()}
      >
        Copy link
      </BarButton>

      {!mobile && (
        <BarButton ref={shareButtonRef} aria-haspopup="dialog" onClick={onOpenShare}>
          Share…
        </BarButton>
      )}

      {/* Always in the page, so a change of its text is announced. Shown for a few seconds after a copy. */}
      <p
        role="status"
        aria-live="polite"
        data-visible={copyNote ? (copyNote.ok ? "ok" : "failed") : undefined}
        className={copyNote ? "ui-sharebar-feedback" : "sr-only"}
      >
        {message}
      </p>
    </div>
  );
}
