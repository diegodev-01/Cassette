import type { TapeDesign } from "../domain/design";

/** What a tape is called when its J-Card has no title. */
export const UNTITLED_TAPE = "Untitled tape";

/** The tape's name: the J-Card title, or "Untitled tape". */
export function tapeName(design: TapeDesign): string {
  return design.j_card.title.trim() === "" ? UNTITLED_TAPE : design.j_card.title;
}

/** Title for a share sheet, an email subject or a card: "Cassette — Road trip". */
export function shareTitle(design: TapeDesign): string {
  return `Cassette — ${tapeName(design)}`;
}

/** A short line that goes with the link. It carries no contact info and no track data. */
export function shareMessage(design: TapeDesign): string {
  return design.j_card.title.trim() === ""
    ? "Here's a tape I made on Cassette."
    : `Here's a tape I made on Cassette: “${design.j_card.title}”.`;
}

/** The first `max` characters (by code point) of `text` on one line, with “…” when it was cut. */
export function excerpt(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  const points = Array.from(line);
  return points.length <= max ? line : `${points.slice(0, max).join("").trimEnd()}…`;
}

export interface QuickLink {
  id: "email" | "whatsapp" | "telegram" | "x";
  label: string;
  href: string;
}

/**
 * Links that open a messaging or mail app with the tape already written. The URL and the texts
 * are percent-encoded, so a `#`, `&` or space in them cannot change the link they sit in.
 */
export function quickLinks(url: string, title: string, message: string): QuickLink[] {
  const enc = encodeURIComponent;
  return [
    {
      id: "email",
      label: "Email",
      href: `mailto:?subject=${enc(title)}&body=${enc(`${message}\n\n${url}`)}`,
    },
    { id: "whatsapp", label: "WhatsApp", href: `https://wa.me/?text=${enc(`${message} ${url}`)}` },
    {
      id: "telegram",
      label: "Telegram",
      href: `https://t.me/share/url?url=${enc(url)}&text=${enc(message)}`,
    },
    {
      id: "x",
      label: "X",
      href: `https://x.com/intent/post?url=${enc(url)}&text=${enc(message)}`,
    },
  ];
}

export const QUICK_LINKS_PRIVACY_NOTE =
  "Sharing through these apps sends the link, including your tape and any contact info, to that service.";

/** "1 track", "2 tracks". */
export function trackCount(count: number): string {
  return `${count} ${count === 1 ? "track" : "tracks"}`;
}
