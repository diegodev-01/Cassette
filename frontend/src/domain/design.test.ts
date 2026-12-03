import { describe, expect, it } from "vitest";
import { makeDesign } from "../test/fixtures";
import {
  DEFAULT_TAPE_DESIGN,
  DESIGN_LIMITS,
  DESIGN_SCHEMA_VERSION,
  capDedication,
  capText,
  codePointLength,
  parseTapeDesign,
  sanitizeDedication,
  sanitizeText,
  serializeTapeDesign,
  type TapeDesign,
} from "./design";

const roundTrip = (design: TapeDesign) =>
  parseTapeDesign(JSON.parse(JSON.stringify(serializeTapeDesign(design))));

const valid = () => JSON.parse(JSON.stringify(DEFAULT_TAPE_DESIGN)) as Record<string, any>;

describe("DEFAULT_TAPE_DESIGN", () => {
  it("is schema v1 with the clear 90s shell and no text", () => {
    expect(DESIGN_SCHEMA_VERSION).toBe(1);
    expect(DEFAULT_TAPE_DESIGN.schema_version).toBe(1);
    expect(DEFAULT_TAPE_DESIGN.shell).toBe("clear_90s");
    expect(DEFAULT_TAPE_DESIGN.j_card.title).toBe("");
    expect(DEFAULT_TAPE_DESIGN.center_sticker.text).toBe("");
    expect(DEFAULT_TAPE_DESIGN.dedication).toBe("");
  });
});

describe("sanitizeText", () => {
  it("normalizes to NFC", () => {
    expect(sanitizeText("e\u0301", 10)).toBe("\u00e9");
  });

  it("collapses spaces and tabs, trims, and turns line breaks into spaces", () => {
    expect(sanitizeText("  a \t\t b\r\nc\n  ", 20)).toBe("a b c");
  });

  it("strips control characters and lone surrogates", () => {
    expect(sanitizeText("a\u0000b\u0007c\u007fd\u0085e\ud800f", 20)).toBe("abcdef");
  });

  it("strips bidi overrides, isolates and marks", () => {
    expect(sanitizeText("a\u202Eb\u202Ac\u2066d\u2069e\u200Ff\u061Cg\uFEFFh", 20)).toBe("abcdefgh");
  });

  it("keeps <script> text as literal text", () => {
    const hostile = '<script>alert("x")</script>';
    expect(sanitizeText(hostile, 40)).toBe(hostile);
  });

  it("caps by code points and counts an emoji as one", () => {
    expect(sanitizeText("😀".repeat(30), 24)).toBe("😀".repeat(24));
    expect(codePointLength(sanitizeText("😀".repeat(30), 24))).toBe(24);
  });

  it("keeps a ZWJ emoji sequence intact when under the cap", () => {
    expect(sanitizeText("👩‍🎤", 10)).toBe("👩‍🎤");
  });

  it("does not leave a trailing space after the cap", () => {
    expect(sanitizeText("abc def", 4)).toBe("abc");
  });

  it("is idempotent", () => {
    const once = sanitizeText("  e\u0301\u0000\u0301  x\t\ty 😀😀 ", 6);
    expect(sanitizeText(once, 6)).toBe(once);
  });
});

describe("sanitizeDedication", () => {
  it("keeps line breaks, turning CRLF and CR into LF", () => {
    expect(sanitizeDedication("one\r\ntwo\rthree")).toBe("one\ntwo\nthree");
  });

  it("keeps at most 4 lines", () => {
    expect(sanitizeDedication("1\n2\n3\n4\n5\n6")).toBe("1\n2\n3\n4");
  });

  it("trims each line, collapses spaces, and drops outer blank lines", () => {
    expect(sanitizeDedication("\n\n  a   b \t c \n   d  \n\n")).toBe("a b c\nd");
  });

  it("strips control and bidi characters but keeps newlines", () => {
    expect(sanitizeDedication("a\u202E\u0000b\nc\u2066")).toBe("ab\nc");
  });

  it("caps at 80 code points", () => {
    const out = sanitizeDedication("😀".repeat(200));
    expect(codePointLength(out)).toBe(DESIGN_LIMITS.dedication);
  });

  it("applies both caps together", () => {
    const out = sanitizeDedication(`${"a".repeat(100)}\n${"b".repeat(100)}\nc\nd\ne`);
    expect(codePointLength(out)).toBeLessThanOrEqual(DESIGN_LIMITS.dedication);
    expect(out.split("\n").length).toBeLessThanOrEqual(4);
  });

  it("returns an empty string for whitespace only", () => {
    expect(sanitizeDedication(" \n\t\n ")).toBe("");
  });

  it("keeps <script> text as literal text", () => {
    expect(sanitizeDedication("<img src=x onerror=alert(1)>")).toBe("<img src=x onerror=alert(1)>");
  });

  it("is idempotent", () => {
    const once = sanitizeDedication("  a\u0000 \r\n\n b \n c\n d\n e 😀".repeat(3));
    expect(sanitizeDedication(once)).toBe(once);
  });
});

describe("input caps", () => {
  it("capText keeps a typed trailing space and turns line breaks into spaces", () => {
    expect(capText("ab ", 10)).toBe("ab ");
    expect(capText("a\nb", 10)).toBe("a b");
  });

  it("capText caps by code points", () => {
    expect(capText("😀😀😀", 2)).toBe("😀😀");
  });

  it("capDedication keeps a trailing newline but caps lines and length", () => {
    expect(capDedication("a\n")).toBe("a\n");
    expect(capDedication("1\n2\n3\n4\n5")).toBe("1\n2\n3\n4");
    expect(codePointLength(capDedication("😀".repeat(200)))).toBe(80);
  });
});

describe("serializeTapeDesign", () => {
  it("returns a sanitized plain object", () => {
    const out = serializeTapeDesign(
      makeDesign({
        j_card: { title: "  Road \u202E trip  ", typography: "pencil", ink: "blue" },
        center_sticker: { text: "x".repeat(50), typography: "typewriter", ink: "red" },
        dedication: "a\r\nb\n\n\n\nc\nd\ne",
      }),
    );
    expect(out.j_card.title).toBe("Road trip");
    expect(out.center_sticker.text).toBe("x".repeat(DESIGN_LIMITS.stickerText));
    expect(out.dedication).toBe("a\nb");
    expect(Object.keys(out).sort()).toEqual(
      ["center_sticker", "dedication", "j_card", "schema_version", "shell"].sort(),
    );
  });

  it("does not mutate its input", () => {
    const design = makeDesign({ dedication: "a \r\n b" });
    serializeTapeDesign(design);
    expect(design.dedication).toBe("a \r\n b");
  });
});

describe("serialize -> JSON -> parse", () => {
  it("round-trips the default design", () => {
    expect(roundTrip(DEFAULT_TAPE_DESIGN)).toEqual(DEFAULT_TAPE_DESIGN);
  });

  it("round-trips a fully customized design", () => {
    const design = makeDesign({
      shell: "gold",
      j_card: { title: "Summer ’94 😀", typography: "typewriter", ink: "green" },
      center_sticker: { text: "Side A", typography: "pencil", ink: "red" },
      dedication: "For Ana,\nlove always.\n— D",
    });
    expect(roundTrip(design)).toEqual(design);
  });

  it("round-trips every shell", () => {
    for (const shell of ["clear_90s", "matte_black", "bone_white", "neon", "gold"] as const) {
      expect(roundTrip(makeDesign({ shell }))).toEqual(makeDesign({ shell }));
    }
  });

  it("round-trips hostile text as literal text", () => {
    const design = makeDesign({
      j_card: { title: "<script>alert(1)</script>", typography: "marker", ink: "black" },
    });
    expect(roundTrip(design)).toEqual(design);
  });
});

describe("parseTapeDesign", () => {
  it("accepts a valid object", () => {
    expect(parseTapeDesign(valid())).toEqual(DEFAULT_TAPE_DESIGN);
  });

  it.each([undefined, null, 5, "design", true, [], [valid()], () => valid()])(
    "returns null for a non-object (%s)",
    (value) => {
      expect(parseTapeDesign(value)).toBeNull();
    },
  );

  it.each([undefined, 0, 2, "1", null, true])("rejects schema_version %s", (version) => {
    const input = valid();
    input.schema_version = version;
    expect(parseTapeDesign(input)).toBeNull();
  });

  it("rejects a missing schema_version", () => {
    const input = valid();
    delete input.schema_version;
    expect(parseTapeDesign(input)).toBeNull();
  });

  it.each(["Clear 90s", "CLEAR_90S", "", 3, null, undefined, "__proto__"])(
    "rejects shell %s",
    (shell) => {
      const input = valid();
      input.shell = shell;
      expect(parseTapeDesign(input)).toBeNull();
    },
  );

  it.each(["sharpie", "Marker", "", 1, null, undefined, "constructor"])(
    "rejects typography %s",
    (typography) => {
      for (const label of ["j_card", "center_sticker"]) {
        const input = valid();
        input[label].typography = typography;
        expect(parseTapeDesign(input)).toBeNull();
      }
    },
  );

  it.each(["#ff0000", "purple", "Black", 1, null, undefined, "toString"])(
    "rejects ink %s",
    (ink) => {
      for (const label of ["j_card", "center_sticker"]) {
        const input = valid();
        input[label].ink = ink;
        expect(parseTapeDesign(input)).toBeNull();
      }
    },
  );

  it.each([undefined, null, "x", 5, []])("rejects a label that is %s", (label) => {
    const a = valid();
    a.j_card = label;
    expect(parseTapeDesign(a)).toBeNull();
    const b = valid();
    b.center_sticker = label;
    expect(parseTapeDesign(b)).toBeNull();
  });

  it.each([5, null, {}, [], true])("rejects text of the wrong type (%s)", (text) => {
    const a = valid();
    a.j_card.title = text;
    expect(parseTapeDesign(a)).toBeNull();
    const b = valid();
    b.center_sticker.text = text;
    expect(parseTapeDesign(b)).toBeNull();
    const c = valid();
    c.dedication = text;
    expect(parseTapeDesign(c)).toBeNull();
  });

  it("turns missing text into empty strings", () => {
    const input = valid();
    delete input.j_card.title;
    delete input.center_sticker.text;
    delete input.dedication;
    const design = parseTapeDesign(input);
    expect(design?.j_card.title).toBe("");
    expect(design?.center_sticker.text).toBe("");
    expect(design?.dedication).toBe("");
  });

  it("sanitizes and caps text it accepts", () => {
    const input = valid();
    input.j_card.title = `  a\u202E${"b".repeat(100)}`;
    input.center_sticker.text = "x\ny";
    input.dedication = "1\r\n2\r\n3\r\n4\r\n5";
    const design = parseTapeDesign(input);
    expect(codePointLength(design!.j_card.title)).toBe(DESIGN_LIMITS.jCardTitle);
    expect(design!.j_card.title.startsWith("a")).toBe(true);
    expect(design!.j_card.title).not.toContain("\u202E");
    expect(design!.center_sticker.text).toBe("x y");
    expect(design!.dedication).toBe("1\n2\n3\n4");
  });

  it("caps a schema_version 1 design saved under the older 40/24/140 limits, and does not reject it", () => {
    // Text at the old maximums: 40 / 24 / 140 code points (the dedication uses 4 lines).
    const input = valid();
    expect(input.schema_version).toBe(1);
    input.j_card.title = "j".repeat(40);
    input.center_sticker.text = "s".repeat(24);
    input.dedication = ["a".repeat(35), "b".repeat(35), "c".repeat(35), "d".repeat(32)].join("\n");
    expect(codePointLength(input.dedication)).toBe(140);

    const design = parseTapeDesign(input);
    expect(design).not.toBeNull();
    expect(design!.schema_version).toBe(1);
    // Truncated to the new limits (the start is kept), not rejected.
    expect(design!.j_card.title).toBe("j".repeat(30));
    expect(design!.center_sticker.text).toBe("s".repeat(20));
    expect(codePointLength(design!.dedication)).toBe(80);
    expect(design!.dedication.startsWith("a".repeat(35))).toBe(true);
    expect(design!.dedication.split("\n").length).toBeLessThanOrEqual(DESIGN_LIMITS.dedicationLines);
    // Enum fields survive untouched.
    expect(design!.shell).toBe(input.shell);
    expect(design!.j_card.ink).toBe(input.j_card.ink);
  });

  it("keeps <script> text as literal text", () => {
    const input = valid();
    input.dedication = "<script>alert(1)</script>";
    expect(parseTapeDesign(input)?.dedication).toBe("<script>alert(1)</script>");
  });

  it("drops unknown extra fields", () => {
    const input = valid();
    input.no_track_skipping = true;
    input.tape_wear_level = 0.5;
    input.j_card.extra = "x";
    const design = parseTapeDesign(input)!;
    expect(Object.keys(design).sort()).toEqual(
      ["center_sticker", "dedication", "j_card", "schema_version", "shell"].sort(),
    );
    expect(Object.keys(design.j_card).sort()).toEqual(["ink", "title", "typography"]);
  });

  it("does not pollute prototypes from a __proto__ key", () => {
    const input = JSON.parse(
      '{"__proto__":{"polluted":true},"schema_version":1,"shell":"neon",' +
        '"j_card":{"typography":"marker","ink":"black"},' +
        '"center_sticker":{"typography":"marker","ink":"black"}}',
    );
    const design = parseTapeDesign(input);
    expect(design?.shell).toBe("neon");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((design as unknown as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("never throws, even for hostile objects", () => {
    const throwing = new Proxy(
      {},
      {
        get() {
          throw new Error("boom");
        },
      },
    );
    expect(parseTapeDesign(throwing)).toBeNull();
    const getter = valid();
    Object.defineProperty(getter, "shell", {
      get() {
        throw new Error("boom");
      },
    });
    expect(parseTapeDesign(getter)).toBeNull();
  });
});
