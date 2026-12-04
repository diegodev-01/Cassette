/**
 * Share size feedback (design.md "Player and Sharing"). Pure helpers that measure the share URL
 * of the tape on screen with `encodeShareUrl`, so the answer is the one the Share panel gives.
 * Nothing here blocks editing: the Share panel keeps its refusal, and this only reports.
 */
import type { TapeDesign } from "../domain/design";
import { NFC_MAX_URL_BYTES, urlByteLength } from "./nfc";
import { MAX_SHARE_URL_LENGTH, encodeShareUrl, type Contact, type ShareableTape } from "./payload";

/** From this share of the limit on, the meter warns. */
export const SHARE_WARNING_RATIO = 0.85;

export interface ShareMeasure {
  /** Characters in the share URL. */
  length: number;
  /** The most characters a share URL may have. */
  limit: number;
  /** The URL fits `limit`. */
  ok: boolean;
  /** Size of the URL in UTF-8 bytes, the unit an NFC tag is counted in. */
  nfcBytes: number;
  /** The URL fits on an NTAG216 tag. */
  nfcOk: boolean;
}

/**
 * The length of the share URL for `mixtape` and `contact`. A contact that is not valid is left
 * out, because the Share panel asks for a fix before it gives a link. `contact` is expected to
 * be checked already (see `contactFromForm`).
 */
export function measureShare(
  mixtape: ShareableTape,
  contact: Contact | undefined,
  baseUrl: string,
): ShareMeasure {
  let result = encodeShareUrl(mixtape, contact, baseUrl);
  if (!result.ok && result.reason === "invalid_contact") {
    result = encodeShareUrl(mixtape, undefined, baseUrl);
  }
  // `invalid_contact` cannot happen without a contact.
  const length = result.ok || result.reason === "too_large" ? result.length : 0;
  // The fragment is ASCII (the LZ-String URI alphabet), so only the base can be longer in bytes
  // than in characters. This gives the byte size without keeping the URL of a too-large tape.
  const base = baseUrl.split("#", 1)[0];
  const nfcBytes = length - base.length + urlByteLength(base);
  return {
    length,
    limit: MAX_SHARE_URL_LENGTH,
    ok: length <= MAX_SHARE_URL_LENGTH,
    nfcBytes,
    nfcOk: nfcBytes <= NFC_MAX_URL_BYTES,
  };
}

export type ShareSizeState = "ok" | "warning" | "over";

/** `over` past the limit, `warning` from 85% of it, else `ok`. */
export function shareSizeState(measure: Pick<ShareMeasure, "length" | "limit">): ShareSizeState {
  if (measure.length > measure.limit) return "over";
  if (measure.length >= measure.limit * SHARE_WARNING_RATIO) return "warning";
  return "ok";
}

/** What would bring a tape that is too big under the limit. */
export type ShareOverageHint =
  | "contact"
  | "labels"
  | "contact_and_labels"
  /** Even with no contact and no label text the tape is too big. */
  | "tracks";

/** The design with no label or dedication text (typography, ink and shell are kept). */
function withoutDesignText(design: TapeDesign): TapeDesign {
  return {
    ...design,
    j_card: { ...design.j_card, title: "" },
    center_sticker: { ...design.center_sticker, text: "" },
    dedication: "",
  };
}

/**
 * Says what to take out to get under the limit, with at most three more measurements. When
 * removing the contact or clearing the label text would each be enough, the one that saves
 * more is named. Returns `null` when the tape already fits.
 */
export function shareOverageHint(
  mixtape: ShareableTape,
  contact: Contact | undefined,
  baseUrl: string,
): ShareOverageHint | null {
  const current = measureShare(mixtape, contact, baseUrl);
  if (current.ok) return null;

  const plain: ShareableTape = { ...mixtape, design: withoutDesignText(mixtape.design) };
  const noContact = contact ? measureShare(mixtape, undefined, baseUrl) : current;
  const noText = measureShare(plain, contact, baseUrl);

  const contactEnough = contact !== undefined && noContact.ok;
  const textEnough = noText.ok;
  if (contactEnough && textEnough) {
    return current.length - noContact.length >= current.length - noText.length ? "contact" : "labels";
  }
  if (contactEnough) return "contact";
  if (textEnough) return "labels";
  if (measureShare(plain, undefined, baseUrl).ok) return "contact_and_labels";
  return "tracks";
}
