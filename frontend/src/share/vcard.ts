import type { Contact } from "./contact";

/** RFC 6350 §3.2: a content line is at most 75 octets, not counting the line break. */
export const VCARD_MAX_LINE_OCTETS = 75;

const encoder = new TextEncoder();

/** RFC 6350 §3.4 escaping for text values: backslash, comma, semicolon and line breaks. */
export function escapeVCardText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/**
 * RFC 6350 §3.2 line folding: a line is cut so that no line is longer than 75 octets, and each
 * continuation line starts with one space (which counts toward its 75). A UTF-8 sequence is
 * never split. Lines are joined with CRLF.
 */
export function foldVCardLine(line: string): string {
  const lines: string[] = [];
  let current = "";
  let currentOctets = 0;
  for (const character of line) {
    const octets = encoder.encode(character).length;
    if (currentOctets + octets > VCARD_MAX_LINE_OCTETS) {
      lines.push(current);
      current = " ";
      currentOctets = 1;
    }
    current += character;
    currentOctets += octets;
  }
  lines.push(current);
  return lines.join("\r\n");
}

/** A vCard 4.0 for `contact`, CRLF line ends, escaped and folded. */
export function buildVCard(contact: Contact): string {
  const lines = ["BEGIN:VCARD", "VERSION:4.0", `FN:${escapeVCardText(contact.fn)}`];
  if (contact.email) lines.push(`EMAIL:${escapeVCardText(contact.email)}`);
  if (contact.tel) lines.push(`TEL:${escapeVCardText(contact.tel)}`);
  lines.push("END:VCARD");
  return `${lines.map(foldVCardLine).join("\r\n")}\r\n`;
}

export function vCardBlob(contact: Contact): Blob {
  return new Blob([buildVCard(contact)], { type: "text/vcard;charset=utf-8" });
}
