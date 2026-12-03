import { describe, expect, it } from "vitest";
import { VCARD_MAX_LINE_OCTETS, buildVCard, escapeVCardText, foldVCardLine, vCardBlob } from "./vcard";

const encoder = new TextEncoder();
const octets = (text: string) => encoder.encode(text).length;
const unfold = (text: string) => text.replace(/\r\n /g, "");

describe("escapeVCardText", () => {
  it("escapes backslash, comma, semicolon and newlines (RFC 6350)", () => {
    expect(escapeVCardText("a,b;c\\d")).toBe("a\\,b\\;c\\\\d");
    expect(escapeVCardText("one\ntwo")).toBe("one\\ntwo");
    expect(escapeVCardText("one\r\ntwo\rthree")).toBe("one\\ntwo\\nthree");
  });

  it("escapes the backslash first, so it does not double-escape the others", () => {
    expect(escapeVCardText("\\,")).toBe("\\\\\\,");
    expect(escapeVCardText("\\n")).toBe("\\\\n");
  });

  it("leaves other text alone", () => {
    expect(escapeVCardText("Ana López +34 600:1")).toBe("Ana López +34 600:1");
  });
});

describe("foldVCardLine", () => {
  it("keeps a short line as it is", () => {
    expect(foldVCardLine("FN:Ana")).toBe("FN:Ana");
    expect(foldVCardLine("x".repeat(75))).toBe("x".repeat(75));
  });

  it("folds a line longer than 75 octets with CRLF and one space", () => {
    const folded = foldVCardLine("x".repeat(76));
    expect(folded).toBe(`${"x".repeat(75)}\r\n x`);
  });

  it("keeps every physical line within 75 octets, continuation space included", () => {
    const line = `NOTE:${"abcdefghij".repeat(30)}`;
    const folded = foldVCardLine(line);
    const physical = folded.split("\r\n");
    expect(physical.length).toBeGreaterThan(1);
    for (const piece of physical) expect(octets(piece)).toBeLessThanOrEqual(VCARD_MAX_LINE_OCTETS);
    for (const piece of physical.slice(1)) expect(piece.startsWith(" ")).toBe(true);
    expect(unfold(folded)).toBe(line);
  });

  it("counts octets, not characters, and never splits a multi-byte character", () => {
    const line = `FN:${"日本語の名前".repeat(12)}😀😀😀é`;
    const folded = foldVCardLine(line);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for (const piece of folded.split("\r\n")) {
      expect(octets(piece)).toBeLessThanOrEqual(VCARD_MAX_LINE_OCTETS);
      // Each physical line is valid UTF-8 on its own, so no sequence was cut.
      expect(() => decoder.decode(encoder.encode(piece))).not.toThrow();
      expect(piece).not.toContain("\uFFFD");
    }
    expect(unfold(folded)).toBe(line);
  });

  it("folds exactly at the boundary for 3-byte characters", () => {
    // 25 characters x 3 octets = 75 octets: one line. 26 characters: two lines.
    expect(foldVCardLine("日".repeat(25)).split("\r\n")).toHaveLength(1);
    const folded = foldVCardLine("日".repeat(26)).split("\r\n");
    expect(folded).toHaveLength(2);
    expect(folded[0]).toBe("日".repeat(25));
    expect(folded[1]).toBe(" 日");
  });
});

describe("buildVCard", () => {
  it("builds a vCard 4.0 with CRLF line ends", () => {
    const card = buildVCard({ fn: "Ana López", email: "ana@example.com", tel: "+34 600 123 456" });
    expect(card).toBe(
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "FN:Ana López",
        "EMAIL:ana@example.com",
        "TEL:+34 600 123 456",
        "END:VCARD",
        "",
      ].join("\r\n"),
    );
    expect(card.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });

  it("omits the optional fields that are missing", () => {
    expect(buildVCard({ fn: "Ana" })).toBe("BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Ana\r\nEND:VCARD\r\n");
  });

  it("escapes values, so a value cannot add a property", () => {
    const card = buildVCard({ fn: "Ana, Bo; C\\D\nEND:VCARD\nFN:Evil" });
    const lines = card.split("\r\n");
    expect(lines).toEqual([
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Ana\\, Bo\\; C\\\\D\\nEND:VCARD\\nFN:Evil",
      "END:VCARD",
      "",
    ]);
  });

  it("folds long values at 75 octets and unfolds to the original", () => {
    const fn = "日本語の名前、".repeat(9);
    const card = buildVCard({ fn, email: `${"a".repeat(90)}@example.com`, tel: "+34 600 123 456" });
    for (const line of card.split("\r\n")) {
      expect(octets(line)).toBeLessThanOrEqual(VCARD_MAX_LINE_OCTETS);
    }
    expect(unfold(card)).toContain(`FN:${escapeVCardText(fn)}`);
    expect(unfold(card)).toContain(`EMAIL:${"a".repeat(90)}@example.com`);
  });
});

describe("vCardBlob", () => {
  it("is a text/vcard Blob holding the card", async () => {
    const blob = vCardBlob({ fn: "Ana" });
    expect(blob.type).toBe("text/vcard;charset=utf-8");
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(blob);
    });
    expect(text).toBe(buildVCard({ fn: "Ana" }));
  });
});
