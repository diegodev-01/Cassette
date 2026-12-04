/**
 * The share payload (design.md "Sharing"): `{v:1, format, a, b?, d, c?}`, compressed with
 * LZ-String into the URL fragment `#s=`. It holds `track_id` references and the design, never
 * track data or `playback` URLs. Nothing is truncated: a payload that does not fit is refused.
 */
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";
import { parseTapeDesign, serializeTapeDesign, isOneOf, type TapeDesign } from "../domain/design";
import type { Mixtape } from "../domain/mixtape";
import { TAPE_FORMAT_IDS, type TapeFormat } from "../domain/tape";
import { MAX_TRACKS_PER_SIDE, isTrackId } from "../domain/trackId";
import { validateContact, type Contact, type ContactError } from "./contact";

export type { Contact } from "./contact";

export const SHARE_PAYLOAD_VERSION = 1 as const;

/** A generated share URL is never longer than this, in characters. */
export const MAX_SHARE_URL_LENGTH = 1000;

/** A fragment value longer than this is rejected without decompressing it. */
export const MAX_SHARE_FRAGMENT_LENGTH = 2000;

/**
 * A decompressed payload longer than this is rejected before `JSON.parse`. A valid payload is a
 * few kilobytes at most (200 IDs, the design and a contact), and LZ-String can expand 2000
 * characters of input to far more.
 */
export const MAX_SHARE_JSON_LENGTH = 20_000;

export interface SharePayloadV1 {
  v: typeof SHARE_PAYLOAD_VERSION;
  format: TapeFormat;
  /** Side A `track_id` values, in order. */
  a: string[];
  /** Side B `track_id` values. Absent when the tape has no Side B. Notes are not shared. */
  b?: string[];
  d: TapeDesign;
  c?: Contact;
}

/** The parts of a tape that are shared. A saved `Mixtape` has them all. */
export type ShareableTape = Pick<Mixtape, "format" | "side_a" | "side_b" | "design">;

export type EncodeResult =
  | { ok: true; url: string; length: number }
  | { ok: false; reason: "too_large"; length: number }
  | { ok: false; reason: "invalid_contact"; error: ContactError };

/**
 * Builds the share URL `${baseUrl}#s=${encoded}`. `contact` is checked and sanitized first. When
 * the URL is longer than `MAX_SHARE_URL_LENGTH`, nothing is returned but the reason and the
 * length, so the UI can say what to remove (the contact, or tracks).
 */
export function encodeShareUrl(
  mixtape: ShareableTape,
  contact: unknown,
  baseUrl: string,
): EncodeResult {
  const payload: SharePayloadV1 = {
    v: SHARE_PAYLOAD_VERSION,
    format: mixtape.format,
    a: mixtape.side_a.map((entry) => entry.track_id),
    d: serializeTapeDesign(mixtape.design),
  };
  if (mixtape.side_b.length > 0) payload.b = mixtape.side_b.map((entry) => entry.track_id);

  if (contact !== undefined && contact !== null) {
    const checked = validateContact(contact);
    if (!checked.ok) return { ok: false, reason: "invalid_contact", error: checked.error };
    if (checked.contact) payload.c = checked.contact;
  }

  const hashless = baseUrl.split("#", 1)[0];
  const url = `${hashless}#s=${compressToEncodedURIComponent(JSON.stringify(payload))}`;
  if (url.length > MAX_SHARE_URL_LENGTH) return { ok: false, reason: "too_large", length: url.length };
  return { ok: true, url, length: url.length };
}

/** The value of `s` in a fragment like `#s=…` (also `s=…` or `#x=1&s=…`), or `null`. */
function readFragmentValue(hash: string): string | null {
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  for (const part of fragment.split("&")) {
    if (part.startsWith("s=")) return part.slice(2);
  }
  return null;
}

type Dict = Record<string, unknown>;

function asRecord(value: unknown): Dict | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Dict;
}

/** An own property only, so nothing is read through the prototype chain. */
function own(source: Dict, key: string): unknown {
  return Object.hasOwn(source, key) ? source[key] : undefined;
}

/** A list of valid, distinct `track_id` values. `null` for anything else, or too many. */
function readIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_TRACKS_PER_SIDE) return null;
  const ids: string[] = [];
  for (const id of value as unknown[]) {
    if (!isTrackId(id)) return null;
    ids.push(id);
  }
  return ids;
}

function parsePayload(value: unknown): SharePayloadV1 | null {
  const source = asRecord(value);
  if (!source) return null;
  if (own(source, "v") !== SHARE_PAYLOAD_VERSION) return null;

  const format = own(source, "format");
  if (!isOneOf(TAPE_FORMAT_IDS, format)) return null;

  const a = readIds(own(source, "a"));
  if (!a) return null;
  const rawB = own(source, "b");
  const b = rawB === undefined ? [] : readIds(rawB);
  if (!b) return null;

  // A track is on the tape once, on one side.
  if (new Set([...a, ...b]).size !== a.length + b.length) return null;

  const design = parseTapeDesign(own(source, "d"));
  if (!design) return null;

  // The result is built field by field. Nothing from the parsed object is spread into it.
  const payload: SharePayloadV1 = { v: SHARE_PAYLOAD_VERSION, format, a, d: design };
  if (b.length > 0) payload.b = b;

  const rawContact = own(source, "c");
  if (rawContact !== undefined) {
    const checked = validateContact(rawContact);
    if (!checked.ok || !checked.contact) return null;
    payload.c = checked.contact;
  }
  return payload;
}

/**
 * Reads a share payload from a URL fragment (`location.hash`). Returns `null` for anything that
 * is not a valid payload and never throws. The input is untrusted: its length is limited before
 * and after decompression, and the result is a new validated object.
 */
export function decodeSharePayload(hash: string): SharePayloadV1 | null {
  try {
    if (typeof hash !== "string") return null;
    const value = readFragmentValue(hash);
    if (value === null || value === "" || value.length > MAX_SHARE_FRAGMENT_LENGTH) return null;

    const json = decompressFromEncodedURIComponent(value);
    if (typeof json !== "string" || json === "" || json.length > MAX_SHARE_JSON_LENGTH) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return null;
    }
    return parsePayload(parsed);
  } catch {
    return null;
  }
}

/** The page address without a fragment (or query), where a shared tape opens. */
export function currentBaseUrl(): string {
  const { origin, pathname } = window.location;
  return `${origin}${pathname}`;
}

/** True when the fragment carries an `s=` value, valid or not. */
export function hasShareFragment(hash: string): boolean {
  return readFragmentValue(hash) !== null;
}
