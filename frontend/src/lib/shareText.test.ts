import { describe, expect, it } from "vitest";
import { DEFAULT_TAPE_DESIGN, type TapeDesign } from "../domain/design";
import {
  UNTITLED_TAPE,
  excerpt,
  quickLinks,
  shareMessage,
  shareTitle,
  tapeName,
} from "./shareText";

const titled = (title: string): TapeDesign => ({
  ...DEFAULT_TAPE_DESIGN,
  j_card: { ...DEFAULT_TAPE_DESIGN.j_card, title },
});

describe("tape names and share texts", () => {
  it("uses the J-Card title, or 'Untitled tape' for a blank one", () => {
    expect(tapeName(titled("Road trip"))).toBe("Road trip");
    expect(tapeName(titled(""))).toBe(UNTITLED_TAPE);
    expect(tapeName(titled("   "))).toBe(UNTITLED_TAPE);
  });

  it("builds the share title as 'Cassette — <title>'", () => {
    expect(shareTitle(titled("Road trip"))).toBe("Cassette — Road trip");
    expect(shareTitle(titled(""))).toBe("Cassette — Untitled tape");
  });

  it("builds a message that names the app and the tape, with no contact or track data", () => {
    expect(shareMessage(titled("Road trip"))).toBe("Here's a tape I made on Cassette: “Road trip”.");
    expect(shareMessage(titled(""))).toBe("Here's a tape I made on Cassette.");
  });
});

describe("excerpt", () => {
  it("collapses whitespace and line breaks into one line", () => {
    expect(excerpt("For Ana\n\n  love,   D", 80)).toBe("For Ana love, D");
  });

  it("cuts long text with an ellipsis, by code point", () => {
    expect(excerpt("abcdefghij", 5)).toBe("abcde…");
    expect(excerpt("🎵🎶🎵🎶🎵🎶", 4)).toBe("🎵🎶🎵🎶…");
  });

  it("leaves text that fits, and blank text, alone", () => {
    expect(excerpt("short", 80)).toBe("short");
    expect(excerpt(" \n ", 80)).toBe("");
  });
});

describe("quickLinks", () => {
  // A link with characters that would break an unencoded query string.
  const url = "https://cassette.test/app/?a=1&b=2#s=NoIg+DgpgJg$BAbg-X";
  const links = quickLinks(url, "Cassette — Road & roll", "Here's a tape: “A&B”.");
  const byId = (id: string) => links.find((link) => link.id === id)!;

  it("offers email, WhatsApp, Telegram and X, in that order", () => {
    expect(links.map((link) => link.label)).toEqual(["Email", "WhatsApp", "Telegram", "X"]);
  });

  it("encodes the URL, so its #, & and + cannot end the parameter", () => {
    const encoded = encodeURIComponent(url);
    expect(encoded).toContain("%23s%3D");
    expect(encoded).toContain("%26b%3D2");
    expect(byId("telegram").href).toBe(
      `https://t.me/share/url?url=${encoded}&text=${encodeURIComponent("Here's a tape: “A&B”.")}`,
    );
    expect(byId("x").href.startsWith(`https://x.com/intent/post?url=${encoded}&text=`)).toBe(true);
  });

  it("puts the message and the URL together in the WhatsApp text", () => {
    const { href } = byId("whatsapp");
    expect(href.startsWith("https://wa.me/?text=")).toBe(true);
    expect(decodeURIComponent(href.slice("https://wa.me/?text=".length))).toBe(
      `Here's a tape: “A&B”. ${url}`,
    );
  });

  it("writes a mailto with an encoded subject and body, using %20 and not +", () => {
    const { href } = byId("email");
    expect(href.startsWith("mailto:?subject=")).toBe(true);
    expect(href).not.toContain("+Road");
    const params = new URLSearchParams(href.slice("mailto:?".length));
    expect(params.get("subject")).toBe("Cassette — Road & roll");
    expect(params.get("body")).toBe(`Here's a tape: “A&B”.\n\n${url}`);
  });

  it("never leaves a raw # or space in a link", () => {
    for (const { href } of links) {
      expect(href).not.toMatch(/[\s#]/);
    }
  });
});

describe("trackCount", () => {
  it("says track or tracks", async () => {
    const { trackCount } = await import("./shareText");
    expect(trackCount(0)).toBe("0 tracks");
    expect(trackCount(1)).toBe("1 track");
    expect(trackCount(2)).toBe("2 tracks");
  });
});
