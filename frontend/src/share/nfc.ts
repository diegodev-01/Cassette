/**
 * Web NFC tag writing (design.md "Sharing"). It writes a URL record to a tag from a user
 * gesture. It does not do phone-to-phone transfer. Only Chrome on Android has it today.
 */

/** Usable bytes of an NTAG216 tag, the common sticker tag. A longer URL is not offered. */
export const NFC_MAX_URL_BYTES = 868;

/** True when the page can write NFC tags: the API exists and the page is a secure context. */
export function isNfcSupported(): boolean {
  return typeof window !== "undefined" && "NDEFReader" in window && window.isSecureContext === true;
}

/** Size of `url` in UTF-8 bytes, the unit the tag capacity is counted in. */
export function urlByteLength(url: string): number {
  return new TextEncoder().encode(url).length;
}

export const NFC_MESSAGES = {
  writing: "Hold your phone near the tag…",
  success: "Tape written to the tag.",
  notAllowed: "NFC permission was denied. Allow NFC for this site and try again.",
  notSupported: "NFC isn't available on this device, or it's turned off.",
  aborted: "Writing was cancelled.",
  network: "Couldn't write to the tag. It may be too small, or it moved away too soon.",
  generic: "Couldn't write to the tag. Try again.",
} as const;

/**
 * A friendly message for a failed write. The error text itself is never shown: it can be
 * technical, and it is not meant for the user. `NetworkError` is what Chrome reports when the
 * tag is too small or the write fails.
 */
export function nfcErrorMessage(error: unknown): string {
  const name =
    typeof error === "object" && error !== null ? (error as { name?: unknown }).name : undefined;
  switch (name) {
    case "NotAllowedError":
      return NFC_MESSAGES.notAllowed;
    case "NotSupportedError":
      return NFC_MESSAGES.notSupported;
    case "AbortError":
      return NFC_MESSAGES.aborted;
    case "NetworkError":
      return NFC_MESSAGES.network;
    default:
      return NFC_MESSAGES.generic;
  }
}
