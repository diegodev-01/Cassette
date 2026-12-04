import { describe, expect, it } from "vitest";
import { makeDesign } from "../test/fixtures";
import {
  DEFAULT_TAPE_DESIGN,
  DESIGN_LIMITS,
  DESIGN_SCHEMA_VERSION,
  LABEL_TEMPLATES,
  LABEL_TYPOGRAPHIES,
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

/** A design as version 1 wrote it: no template, spine or side notes. */
const validV1 = () =>
  ({
    schema_version: 1,
    shell: "clear_90s",
    j_card: { title: "", typography: "marker", ink: "black" },
    center_sticker: { text: "", typography: "marker", ink: "black" },
    dedication: "",
  }) as Record<string, any>;

const V2_KEYS = [
  "center_sticker",
  "dedication",
  "j_card",
  "label_template",
  "schema_version",
  "shell",
  "side_notes",
  "spine",
];

describe("DEFAULT_TAPE_DESIGN", () => {
  it("is schema v2 with the clear 90s shell, the classic lined template and no text", () => {
    expect(DESIGN_SCHEMA_VERSION).toBe(2);
    expect(DEFAULT_TAPE_DESIGN.schema_version).toBe(2);
    expect(DEFAULT_TAPE_DESIGN.shell).toBe("clear_90s");
    expect(DEFAULT_TAPE_DESIGN.label_template).toBe("classic_lined");
    expect(DEFAULT_TAPE_DESIGN.j_card.title).toBe("");
    expect(DEFAULT_TAPE_DESIGN.center_sticker.text).toBe("");
    expect(DEFAULT_TAPE_DESIGN.spine).toEqual({ text: "", typography: "printed", ink: "black" });
    expect(DEFAULT_TAPE_DESIGN.side_notes).toEqual({ a: "", b: "" });
    expect(DEFAULT_TAPE_DESIGN.dedication).toBe("");
  });

  it("offers the four templates and the printed typography", () => {
    expect([...LABEL_TEMPLATES]).toEqual(["classic_lined", "minimal", "retro_stripe", "typewriter_card"]);
    expect([...LABEL_TYPOGRAPHIES]).toEqual(["marker", "typewriter", "pencil", "printed"]);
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
    expect(Object.keys(out).sort()).toEqual(V2_KEYS);
  });

  it("always writes schema version 2", () => {
    const old = { ...DEFAULT_TAPE_DESIGN, schema_version: 1 } as unknown as TapeDesign;
    expect(serializeTapeDesign(old).schema_version).toBe(2);
  });

  it("sanitizes the spine and the side notes", () => {
    const out = serializeTapeDesign(
      makeDesign({
        spine: { text: ` Road\u202E\u0000  trip ${"x".repeat(40)}`, typography: "printed", ink: "red" },
        side_notes: { a: "a\nb\u202E", b: "😀".repeat(40) },
      }),
    );
    expect(out.spine.text).not.toContain("\u202E");
    expect(codePointLength(out.spine.text)).toBe(DESIGN_LIMITS.spineText);
    expect(out.side_notes.a).toBe("a b");
    expect(codePointLength(out.side_notes.b)).toBe(DESIGN_LIMITS.sideNote);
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

  it("round-trips a design that uses every v2 field", () => {
    const design = makeDesign({
      shell: "matte_black",
      label_template: "typewriter_card",
      j_card: { title: "Mix", typography: "printed", ink: "blue" },
      spine: { text: "Summer ’94", typography: "pencil", ink: "green" },
      side_notes: { a: "Daytime 🌞", b: "Night drive 🌙" },
    });
    expect(roundTrip(design)).toEqual(design);
  });

  it.each(LABEL_TEMPLATES)("round-trips the %s template", (label_template) => {
    expect(roundTrip(makeDesign({ label_template }))).toEqual(makeDesign({ label_template }));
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

  it.each([undefined, 0, 3, 99, "1", "2", null, true, -1, 1.5])(
    "rejects schema_version %s",
    (version) => {
      for (const input of [valid(), validV1()]) {
        input.schema_version = version;
        expect(parseTapeDesign(input)).toBeNull();
      }
    },
  );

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
    const input = validV1();
    input.j_card.title = "j".repeat(40);
    input.center_sticker.text = "s".repeat(24);
    input.dedication = ["a".repeat(35), "b".repeat(35), "c".repeat(35), "d".repeat(32)].join("\n");
    expect(codePointLength(input.dedication)).toBe(140);

    const design = parseTapeDesign(input);
    expect(design).not.toBeNull();
    expect(design!.schema_version).toBe(2);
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
    expect(Object.keys(design).sort()).toEqual(V2_KEYS);
    expect(Object.keys(design.j_card).sort()).toEqual(["ink", "title", "typography"]);
  });

  it("does not pollute prototypes from a __proto__ key", () => {
    const input = JSON.parse(
      '{"__proto__":{"polluted":true},"schema_version":2,"shell":"neon","label_template":"minimal",' +
        '"j_card":{"typography":"marker","ink":"black"},' +
        '"center_sticker":{"typography":"marker","ink":"black"},' +
        '"spine":{"__proto__":{"polluted":true},"typography":"printed","ink":"black"},' +
        '"side_notes":{"__proto__":{"polluted":true},"a":"x"}}',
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

describe("parseTapeDesign: v1 migration", () => {
  it("migrates a version 1 design to version 2 with defaults", () => {
    const input = validV1();
    input.shell = "gold";
    input.j_card = { title: "Road trip", typography: "pencil", ink: "blue" };
    input.center_sticker = { text: "Side A", typography: "typewriter", ink: "red" };
    input.dedication = "For Ana";
    expect(parseTapeDesign(input)).toEqual({
      schema_version: 2,
      shell: "gold",
      label_template: "classic_lined",
      j_card: { title: "Road trip", typography: "pencil", ink: "blue" },
      center_sticker: { text: "Side A", typography: "typewriter", ink: "red" },
      spine: { text: "", typography: "printed", ink: "black" },
      side_notes: { a: "", b: "" },
      dedication: "For Ana",
    });
  });

  it("does not read v2 fields from a version 1 design", () => {
    const input = validV1();
    input.label_template = "minimal";
    input.spine = { text: "Sneaky", typography: "marker", ink: "red" };
    input.side_notes = { a: "x", b: "y" };
    const design = parseTapeDesign(input)!;
    expect(design.label_template).toBe("classic_lined");
    expect(design.spine.text).toBe("");
    expect(design.side_notes).toEqual({ a: "", b: "" });
  });

  it("returns a fresh object for each migration, not the shared defaults", () => {
    const a = parseTapeDesign(validV1())!;
    const b = parseTapeDesign(validV1())!;
    expect(a).toEqual(b);
    expect(a).not.toBe(DEFAULT_TAPE_DESIGN);
    expect(a.side_notes).not.toBe(b.side_notes);
  });

  it("is idempotent: parsing the migrated design gives the same design", () => {
    const once = parseTapeDesign(validV1())!;
    expect(parseTapeDesign(once)).toEqual(once);
  });

  it("still rejects a version 1 design that was invalid as version 1", () => {
    const input = validV1();
    input.shell = "chrome";
    expect(parseTapeDesign(input)).toBeNull();
    const other = validV1();
    delete other.center_sticker;
    expect(parseTapeDesign(other)).toBeNull();
  });

  it("does not accept the printed typography as a v1 enum value being missing", () => {
    const input = validV1();
    input.j_card.typography = "printed";
    // `printed` is a valid typography of both versions: v1 data never has it, but it is not unsafe.
    expect(parseTapeDesign(input)?.j_card.typography).toBe("printed");
  });
});

describe("parseTapeDesign: v2 fields", () => {
  it.each(["classic_lined", "minimal", "retro_stripe", "typewriter_card"])(
    "accepts the %s template",
    (template) => {
      const input = valid();
      input.label_template = template;
      expect(parseTapeDesign(input)?.label_template).toBe(template);
    },
  );

  it.each(["", "Classic", "classic", "stripe", 1, null, undefined, "__proto__", "constructor"])(
    "rejects the label_template %s",
    (template) => {
      const input = valid();
      input.label_template = template;
      expect(parseTapeDesign(input)).toBeNull();
    },
  );

  it("requires the template, spine and side notes in a version 2 design", () => {
    for (const key of ["label_template", "spine", "side_notes"]) {
      const input = valid();
      delete input[key];
      expect(parseTapeDesign(input), key).toBeNull();
    }
  });

  it.each([undefined, null, "x", 5, [], true])("rejects a spine that is %s", (spine) => {
    const input = valid();
    input.spine = spine;
    expect(parseTapeDesign(input)).toBeNull();
  });

  it.each([null, "x", 5, [], true])("rejects side_notes that are %s", (notes) => {
    const input = valid();
    input.side_notes = notes;
    expect(parseTapeDesign(input)).toBeNull();
  });

  it.each(["sharpie", "Printed", "", 1, null, undefined, "constructor"])(
    "rejects the spine typography %s",
    (typography) => {
      const input = valid();
      input.spine.typography = typography;
      expect(parseTapeDesign(input)).toBeNull();
    },
  );

  it.each(["#fff", "purple", "", 1, null, undefined, "toString"])("rejects the spine ink %s", (ink) => {
    const input = valid();
    input.spine.ink = ink;
    expect(parseTapeDesign(input)).toBeNull();
  });

  it.each([5, null, {}, [], true])("rejects spine and note text of the wrong type (%s)", (text) => {
    const spine = valid();
    spine.spine.text = text;
    expect(parseTapeDesign(spine)).toBeNull();
    const a = valid();
    a.side_notes.a = text;
    expect(parseTapeDesign(a)).toBeNull();
    const b = valid();
    b.side_notes.b = text;
    expect(parseTapeDesign(b)).toBeNull();
  });

  it("turns missing spine and note text into empty strings", () => {
    const input = valid();
    delete input.spine.text;
    delete input.side_notes.a;
    delete input.side_notes.b;
    const design = parseTapeDesign(input)!;
    expect(design.spine.text).toBe("");
    expect(design.side_notes).toEqual({ a: "", b: "" });
  });

  it("drops unknown keys inside the spine and the side notes", () => {
    const input = valid();
    input.spine.extra = "x";
    input.side_notes.c = "x";
    const design = parseTapeDesign(input)!;
    expect(Object.keys(design.spine).sort()).toEqual(["ink", "text", "typography"]);
    expect(Object.keys(design.side_notes).sort()).toEqual(["a", "b"]);
  });
});

describe("v2 limits and hostile input", () => {
  it("has the documented limits", () => {
    expect(DESIGN_LIMITS).toMatchObject({ spineText: 24, sideNote: 24 });
  });

  it("caps the spine and each side note at 24 code points, by code point not UTF-16 unit", () => {
    const input = valid();
    input.spine.text = "😀".repeat(40);
    input.side_notes.a = "é".repeat(40);
    input.side_notes.b = "👩‍🎤".repeat(40);
    const design = parseTapeDesign(input)!;
    expect(codePointLength(design.spine.text)).toBe(24);
    expect(codePointLength(design.side_notes.a)).toBe(24);
    expect(codePointLength(design.side_notes.b)).toBeLessThanOrEqual(24);
  });

  it("keeps the spine and the notes on a single line", () => {
    const input = valid();
    input.spine.text = "one\ntwo\r\nthree";
    input.side_notes.a = "a\u2028b\u2029c\nd";
    input.side_notes.b = "\n\n";
    const design = parseTapeDesign(input)!;
    expect(design.spine.text).toBe("one two three");
    expect(design.side_notes.a).not.toMatch(/[\n\r\u2028\u2029]/);
    expect(design.side_notes.b).toBe("");
  });

  it("strips bidi and control characters from the new text fields", () => {
    const hostile = "a\u202Eb\u202Ac\u2066d\u2069e\u200Ff\u061Cg\uFEFFh\u0000i\u0007j\ud800k";
    const input = valid();
    input.spine.text = hostile;
    input.side_notes.a = hostile;
    input.side_notes.b = hostile;
    const design = parseTapeDesign(input)!;
    for (const text of [design.spine.text, design.side_notes.a, design.side_notes.b]) {
      expect(text).toBe("abcdefghijk");
    }
  });

  it("keeps markup as literal text in the new fields", () => {
    const hostile = "<img onerror=alert(1)>";
    expect(codePointLength(hostile)).toBeLessThanOrEqual(24);
    const input = valid();
    input.spine.text = hostile;
    input.side_notes.a = hostile;
    input.side_notes.b = '"><script>x</script>';
    const design = parseTapeDesign(input)!;
    expect(design.spine.text).toBe(hostile);
    expect(design.side_notes.a).toBe(hostile);
    expect(design.side_notes.b).toBe('"><script>x</script>');
  });

  it("serialize then parse is stable for hostile new text", () => {
    const design = makeDesign({
      spine: { text: "x\u202Ey\u0000 z", typography: "printed", ink: "black" },
      side_notes: { a: "<b>a</b>\n", b: "\u2066b" },
    });
    const out = roundTrip(design)!;
    expect(out.spine.text).toBe("xy z");
    expect(out.side_notes).toEqual({ a: "<b>a</b>", b: "b" });
    expect(roundTrip(out)).toEqual(out);
  });
});
