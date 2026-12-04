import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { CONTACT_LIMITS, type ContactField } from "../share/contact";
import { shareOverageHint } from "../share/measure";
import {
  MAX_SHARE_URL_LENGTH,
  currentBaseUrl,
  encodeShareUrl,
  type EncodeResult,
  type ShareableTape,
} from "../share/payload";
import { useContactForm, type ContactForm } from "../share/useContactForm";
import { NfcWrite } from "./NfcWrite";
import { OVERAGE_HINTS } from "./ShareSizeMeter";
import { ShareQr } from "./ShareQr";
import { ShareCard } from "./share/ShareCard";
import { ShareSend } from "./share/ShareSend";

export const CONTACT_WARNING =
  "Anyone who scans this code or opens the link can read this contact info.";

/** How long "Copied!" stays next to the button. */
export const COPIED_RESET_MS = 2000;
export const COPIED_MESSAGE = "Copied!";
export const COPY_FAILED_MESSAGE = "Couldn't copy automatically. Select the link and copy it.";

interface SharePanelProps {
  /** The tape on screen. `null` when it has no Side A track to share. */
  tape: ShareableTape | null;
  /** The address the link points to. Defaults to this page without its fragment. */
  baseUrl?: string;
  /**
   * The contact form state, when the page owns it (so the size meter can read it too).
   * Without it, the panel keeps its own.
   */
  contactForm?: ContactForm;
}

const BUTTON =
  "rounded border border-stone-600 px-3 py-1 font-mono text-sm text-stone-300 hover:border-amber-400 hover:text-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 disabled:cursor-not-allowed disabled:border-stone-700 disabled:text-stone-500";

const INPUT =
  "rounded border border-stone-600 bg-stone-900 px-2 py-1 font-mono text-sm text-stone-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 aria-[invalid=true]:border-red-400";

const HEADING = "font-display text-lg text-amber-400";

const BLOCKED_REASON_ID = "share-blocked-reason";

const FIELDS: { field: ContactField; label: string; type: string; autoComplete: string }[] = [
  { field: "fn", label: "Name", type: "text", autoComplete: "off" },
  { field: "email", label: "Email", type: "email", autoComplete: "off" },
  { field: "tel", label: "Phone", type: "tel", autoComplete: "off" },
];

/** Copies with the Clipboard API, and falls back to selecting the text and `execCommand`. */
async function copyText(text: string, input: HTMLInputElement | null): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Blocked or unavailable: try the fallback.
  }
  if (!input || typeof document.execCommand !== "function") return false;
  try {
    input.focus();
    input.select();
    return document.execCommand("copy");
  } catch {
    return false;
  }
}

function tooLargeMessage(length: number, hasContact: boolean): string {
  const what = hasContact
    ? "Remove the contact info or some tracks"
    : "Remove some tracks";
  return `This tape is too big to share as a link (${length} of ${MAX_SHARE_URL_LENGTH} characters). ${what}, or shorten the labels and dedication, and try again.`;
}

/**
 * The content of the Share modal: a card for the tape, an optional contact form and the share
 * link, with the ways to hand it over (copy, QR code as SVG or PNG, the system share sheet,
 * mail and messaging apps, an NFC tag). Nothing is cut to fit: a tape that is too big keeps the
 * actions in view but disabled, with what to remove.
 */
export function SharePanel({ tape, baseUrl, contactForm }: SharePanelProps) {
  const ownForm = useContactForm();
  const { fields, setFields, contact } = contactForm ?? ownForm;
  const [copyStatus, setCopyStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  const resetTimer = useRef<number | null>(null);

  const base = baseUrl ?? currentBaseUrl();
  const share: EncodeResult | null = useMemo(() => {
    if (!tape || !contact.ok) return null;
    return encodeShareUrl(tape, contact.contact ?? undefined, base);
  }, [tape, contact, base]);

  const clearResetTimer = () => {
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    resetTimer.current = null;
  };
  useEffect(() => clearResetTimer, []);

  const onChange = (field: ContactField) => (event: ChangeEvent<HTMLInputElement>) => {
    clearResetTimer();
    setCopyStatus(null);
    setFields((current) => ({ ...current, [field]: event.target.value }));
  };

  const copy = async () => {
    if (!share?.ok) return;
    clearResetTimer();
    const copied = await copyText(share.url, linkInput.current);
    setCopyStatus(copied ? { ok: true, text: COPIED_MESSAGE } : { ok: false, text: COPY_FAILED_MESSAGE });
    if (copied) {
      resetTimer.current = window.setTimeout(() => {
        resetTimer.current = null;
        setCopyStatus(null);
      }, COPIED_RESET_MS);
    }
  };

  const contactError = contact.ok ? null : contact.error;
  const hasContact = contact.ok && contact.contact !== null;
  const tooLarge = share?.ok === false && share.reason === "too_large" ? share : null;
  const overageHint =
    tape && tooLarge ? shareOverageHint(tape, contact.ok ? (contact.contact ?? undefined) : undefined, base) : null;

  return (
    <section aria-label="Share" className="flex flex-col gap-5">
      {tape && <ShareCard tape={tape} />}

      <fieldset className="flex flex-col gap-2 rounded border border-stone-700 p-3">
        <legend className="px-1 font-mono text-sm text-stone-300">Contact info (optional)</legend>
        <p id="contact-warning" className="font-mono text-xs text-amber-300">
          {CONTACT_WARNING}
        </p>
        {FIELDS.map(({ field, label, type, autoComplete }) => {
          const invalid = contactError?.field === field;
          const errorId = `contact-${field}-error`;
          return (
            <div key={field} className="flex flex-col gap-1">
              <label htmlFor={`contact-${field}`} className="font-mono text-sm text-stone-300">
                {label}
              </label>
              <input
                id={`contact-${field}`}
                type={type}
                value={fields[field]}
                maxLength={CONTACT_LIMITS[field] * 2}
                autoComplete={autoComplete}
                aria-invalid={invalid}
                aria-describedby={invalid ? `${errorId} contact-warning` : "contact-warning"}
                onChange={onChange(field)}
                className={INPUT}
              />
              {invalid && (
                <p id={errorId} role="alert" className="font-mono text-xs text-red-300">
                  {contactError.message}
                </p>
              )}
            </div>
          );
        })}
      </fieldset>

      {!tape ? (
        <p className="font-mono text-sm text-stone-400">Add a track to Side A to share the tape.</p>
      ) : contactError ? (
        <p className="font-mono text-sm text-stone-400">Fix the contact info to get a link.</p>
      ) : share?.ok || tooLarge ? (
        <>
          {tooLarge && (
            <div id={BLOCKED_REASON_ID} className="flex flex-col gap-1 font-mono text-sm text-amber-300">
              <p role="status">{tooLargeMessage(tooLarge.length, hasContact)}</p>
              {overageHint && <p className="text-xs">{OVERAGE_HINTS[overageHint]}</p>}
            </div>
          )}

          <div className="flex flex-col gap-2">
            <h3 className={HEADING}>Link</h3>
            {share?.ok && (
              <>
                <label htmlFor="share-link" className="font-mono text-sm text-stone-300">
                  Share link
                </label>
                <input
                  id="share-link"
                  ref={linkInput}
                  readOnly
                  value={share.url}
                  onFocus={(event) => event.currentTarget.select()}
                  className={INPUT}
                />
              </>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={!share?.ok}
                aria-describedby={share?.ok ? undefined : BLOCKED_REASON_ID}
                onClick={() => void copy()}
                className={BUTTON}
              >
                Copy link
              </button>
              {share?.ok && (
                <p className="font-mono text-xs text-stone-400">
                  {share.length} of {MAX_SHARE_URL_LENGTH} characters
                </p>
              )}
            </div>
            {copyStatus && (
              <p
                role="status"
                className={`font-mono text-sm ${copyStatus.ok ? "text-stone-300" : "text-amber-300"}`}
              >
                {copyStatus.text}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <h3 className={HEADING}>QR code</h3>
            <ShareQr url={share?.ok ? share.url : null} blockedReasonId={BLOCKED_REASON_ID} />
          </div>

          <div className="flex flex-col gap-2">
            <h3 className={HEADING}>Send</h3>
            <ShareSend
              url={share?.ok ? share.url : null}
              design={tape.design}
              blockedReasonId={BLOCKED_REASON_ID}
            />
          </div>

          {share?.ok && <NfcWrite url={share.url} />}
        </>
      ) : null}
    </section>
  );
}
