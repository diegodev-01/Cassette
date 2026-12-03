import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { CONTACT_LIMITS, type ContactField } from "../share/contact";
import {
  MAX_SHARE_URL_LENGTH,
  currentBaseUrl,
  encodeShareUrl,
  type EncodeResult,
  type ShareableTape,
} from "../share/payload";
import { useContactForm, type ContactForm } from "../share/useContactForm";
import { NfcWrite } from "./NfcWrite";
import { ShareQr } from "./ShareQr";

export const CONTACT_WARNING =
  "Anyone who scans this code or opens the link can read this contact info.";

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
  "rounded border border-stone-600 px-3 py-1 font-mono text-sm text-stone-300 hover:border-amber-400 hover:text-amber-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 disabled:cursor-not-allowed disabled:border-stone-700 disabled:text-stone-600";

const INPUT =
  "rounded border border-stone-600 bg-stone-900 px-2 py-1 font-mono text-sm text-stone-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-200 aria-[invalid=true]:border-red-400";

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
 * The sharer side: an optional contact form and the share link for the tape on screen. Nothing
 * is cut to fit: a tape that is too big gets an explanation of what to remove.
 */
export function SharePanel({ tape, baseUrl, contactForm }: SharePanelProps) {
  const ownForm = useContactForm();
  const { fields, setFields, contact } = contactForm ?? ownForm;
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const linkInput = useRef<HTMLInputElement>(null);

  const share: EncodeResult | null = useMemo(() => {
    if (!tape || !contact.ok) return null;
    return encodeShareUrl(tape, contact.contact ?? undefined, baseUrl ?? currentBaseUrl());
  }, [tape, contact, baseUrl]);

  const onChange = (field: ContactField) => (event: ChangeEvent<HTMLInputElement>) => {
    setCopyStatus(null);
    setFields((current) => ({ ...current, [field]: event.target.value }));
  };

  const copy = async () => {
    if (!share?.ok) return;
    setCopyStatus(
      (await copyText(share.url, linkInput.current))
        ? "Link copied."
        : "Couldn't copy automatically. Select the link and copy it.",
    );
  };

  const contactError = contact.ok ? null : contact.error;
  const hasContact = contact.ok && contact.contact !== null;

  return (
    <section aria-labelledby="share-heading" className="flex flex-col gap-3">
      <h2 id="share-heading" className="font-mono text-lg font-bold text-amber-400">
        Share
      </h2>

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
        <p className="font-mono text-sm text-stone-500">Add a track to Side A to share the tape.</p>
      ) : contactError ? (
        <p className="font-mono text-sm text-stone-400">Fix the contact info to get a link.</p>
      ) : share?.ok ? (
        <div className="flex flex-col gap-2">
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
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => void copy()} className={BUTTON}>
              Copy link
            </button>
            <p className="font-mono text-xs text-stone-400">
              {share.length} of {MAX_SHARE_URL_LENGTH} characters
            </p>
          </div>
          {copyStatus && (
            <p role="status" className="font-mono text-sm text-stone-300">
              {copyStatus}
            </p>
          )}
          <ShareQr url={share.url} />
          <NfcWrite url={share.url} />
        </div>
      ) : share?.reason === "too_large" ? (
        <p role="status" className="font-mono text-sm text-amber-300">
          {tooLargeMessage(share.length, hasContact)}
        </p>
      ) : null}
    </section>
  );
}
