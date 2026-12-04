import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";
import { describe, expect, it } from "vitest";
import { DEFAULT_TAPE_DESIGN, serializeTapeDesign } from "../domain/design";
import { makeDesign } from "../test/fixtures";
import {
  MAX_SHARE_FRAGMENT_LENGTH,
  MAX_SHARE_URL_LENGTH,
  decodeSharePayload,
  encodeShareUrl,
  hasShareFragment,
  type ShareableTape,
} from "./payload";

const BASE = "https://mixtape.test/";

const ids = (prefix: string, count: number, from = 1) =>
  Array.from({ length: count }, (_, i) => `${prefix}_${from + i}`);

function tape(overrides: Partial<ShareableTape> & { a?: string[]; b?: string[] } = {}): ShareableTape {
  const { a = ["dz_1", "it_22", "au_abc123"], b = [], ...rest } = overrides;
  return {
    format: "C-60",
    side_a: a.map((track_id) => ({ track_id })),
    side_b: b.map((track_id) => ({ track_id, explainability_note: "note that is not shared", origin: "catalog" })),
    design: DEFAULT_TAPE_DESIGN,
    ...rest,
  };
}

function urlOf(result: ReturnType<typeof encodeShareUrl>): string {
  if (!result.ok) throw new Error(`not encoded: ${result.reason}`);
  return result.url;
}

/** A fragment carrying `json` as the compressed payload. */
const fragment = (json: string) => `#s=${compressToEncodedURIComponent(json)}`;

const validDesign = () => JSON.parse(JSON.stringify(DEFAULT_TAPE_DESIGN)) as Record<string, unknown>;

/** A valid payload as a plain object, for tests that break one field at a time. */
const validPayload = (): Record<string, unknown> => ({
  v: 1,
  format: "C-60",
  a: ["dz_1", "dz_2"],
  d: validDesign(),
});

const decodeObject = (value: unknown) => decodeSharePayload(fragment(JSON.stringify(value)));

/** A design as the first version of the app wrote it into share links. */
const v1Design = () => ({
  schema_version: 1,
  shell: "neon",
  j_card: { title: "Road trip", typography: "pencil", ink: "blue" },
  center_sticker: { text: "Side A", typography: "typewriter", ink: "red" },
  dedication: "For Ana",
});

describe("share payload design versions", () => {
  it("encodes the design as schema version 2 with every v2 field", () => {
    const design = makeDesign({
      label_template: "retro_stripe",
      spine: { text: "Summer", typography: "printed", ink: "green" },
      side_notes: { a: "Day", b: "Night" },
    });
    const url = urlOf(encodeShareUrl(tape({ design }), undefined, BASE));
    const json = JSON.parse(decompressFromEncodedURIComponent(url.split("#s=")[1]));
    expect(json.v).toBe(1);
    expect(json.d).toMatchObject({
      schema_version: 2,
      label_template: "retro_stripe",
      spine: { text: "Summer", typography: "printed", ink: "green" },
      side_notes: { a: "Day", b: "Night" },
    });
    expect(decodeSharePayload(url.slice(url.indexOf("#")))?.d).toEqual(serializeTapeDesign(design));
  });

  it("writes version 2 even when the design in memory is a version 1 object", () => {
    const old = { ...DEFAULT_TAPE_DESIGN, schema_version: 1 } as never;
    const url = urlOf(encodeShareUrl(tape({ design: old }), undefined, BASE));
    expect(decodeSharePayload(url.slice(url.indexOf("#")))?.d.schema_version).toBe(2);
  });

  it("still decodes a link that carries a version 1 design, and migrates it", () => {
    const decoded = decodeObject({ ...validPayload(), d: v1Design() });
    expect(decoded?.d).toEqual({
      schema_version: 2,
      shell: "neon",
      label_template: "classic_lined",
      j_card: { title: "Road trip", typography: "pencil", ink: "blue" },
      center_sticker: { text: "Side A", typography: "typewriter", ink: "red" },
      spine: { text: "", typography: "printed", ink: "black" },
      side_notes: { a: "", b: "" },
      dedication: "For Ana",
    });
  });

  it("re-encodes a decoded version 1 link as version 2, and it decodes to the same design", () => {
    const old = decodeObject({ ...validPayload(), d: v1Design() })!;
    const url = urlOf(encodeShareUrl({ ...tape(), design: old.d }, undefined, BASE));
    expect(decodeSharePayload(url.slice(url.indexOf("#")))?.d).toEqual(old.d);
  });

  it("rejects a link whose design has a version that is neither 1 nor 2", () => {
    for (const version of [0, 3, "2", null]) {
      expect(decodeObject({ ...validPayload(), d: { ...v1Design(), schema_version: version } })).toBeNull();
    }
  });

  it("keeps the envelope at v1: the version of the payload did not change", () => {
    expect(decodeObject({ ...validPayload(), v: 2 })).toBeNull();
    expect(decodeObject({ ...validPayload(), v: 1 })).not.toBeNull();
  });

  it("ignores v2 fields that a version 1 design carries", () => {
    const sneaky = { ...v1Design(), spine: { text: "Sneaky", typography: "marker", ink: "red" } };
    expect(decodeObject({ ...validPayload(), d: sneaky })?.d.spine.text).toBe("");
  });

  it("sanitizes and caps the new text fields of a decoded design", () => {
    const design = validDesign() as Record<string, any>;
    design.spine.text = `a\u202E${"b".repeat(80)}`;
    design.side_notes = { a: "x\ny\u0000", b: "😀".repeat(60) };
    const decoded = decodeObject({ ...validPayload(), d: design });
    expect(decoded?.d.spine.text).not.toContain("\u202E");
    expect(Array.from(decoded!.d.spine.text)).toHaveLength(24);
    expect(decoded?.d.side_notes.a).toBe("x y");
    expect(Array.from(decoded!.d.side_notes.b)).toHaveLength(24);
  });
});

describe("encodeShareUrl", () => {
  it("returns `${baseUrl}#s=` followed by the LZ-String payload", () => {
    const result = encodeShareUrl(tape(), undefined, BASE);
    expect(result.ok).toBe(true);
    const url = urlOf(result);
    expect(url.startsWith(`${BASE}#s=`)).toBe(true);
    expect(result).toMatchObject({ length: url.length });

    const json = decompressFromEncodedURIComponent(url.slice(`${BASE}#s=`.length));
    expect(JSON.parse(json)).toEqual({
      v: 1,
      format: "C-60",
      a: ["dz_1", "it_22", "au_abc123"],
      d: DEFAULT_TAPE_DESIGN,
    });
  });

  it("omits `b` when Side B is empty, and carries only the ids when it is not", () => {
    const withoutB = urlOf(encodeShareUrl(tape(), undefined, BASE));
    const jsonA = JSON.parse(decompressFromEncodedURIComponent(withoutB.split("#s=")[1]));
    expect("b" in jsonA).toBe(false);

    const withB = urlOf(encodeShareUrl(tape({ b: ["dz_8", "dz_9"] }), undefined, BASE));
    const jsonB = JSON.parse(decompressFromEncodedURIComponent(withB.split("#s=")[1]));
    expect(jsonB.b).toEqual(["dz_8", "dz_9"]);
    expect(JSON.stringify(jsonB)).not.toContain("not shared");
  });

  it("does not carry the origin of Side B entries", () => {
    const mixed: ShareableTape = {
      ...tape(),
      side_b: [
        { track_id: "dz_8", explainability_note: "Live pick: more.", origin: "live" },
        { track_id: "dz_9", explainability_note: "Similar mood.", origin: "catalog" },
      ],
    };
    const plain: ShareableTape = {
      ...mixed,
      side_b: mixed.side_b.map((entry) => ({ ...entry, origin: "catalog" as const })),
    };
    const url = urlOf(encodeShareUrl(mixed, undefined, BASE));
    expect(url).toBe(urlOf(encodeShareUrl(plain, undefined, BASE)));

    const json = decompressFromEncodedURIComponent(url.split("#s=")[1]);
    expect(JSON.parse(json).b).toEqual(["dz_8", "dz_9"]);
    expect(json).not.toContain("origin");
    expect(json).not.toContain("live");
    expect(decodeSharePayload(url.slice(url.indexOf("#")))).toMatchObject({ b: ["dz_8", "dz_9"] });
  });

  it("serializes the design (sanitized) and drops any fragment already in baseUrl", () => {
    const design = makeDesign({ j_card: { title: "  Road\u0000  trip ", typography: "pencil", ink: "blue" } });
    const url = urlOf(encodeShareUrl(tape({ design }), undefined, `${BASE}?x=1#old`));
    expect(url.startsWith(`${BASE}?x=1#s=`)).toBe(true);
    const decoded = decodeSharePayload(url.slice(url.indexOf("#")));
    expect(decoded?.d).toEqual(serializeTapeDesign(design));
    expect(decoded?.d.j_card.title).toBe("Road trip");
  });

  it("includes a valid contact, sanitized", () => {
    const url = urlOf(
      encodeShareUrl(tape(), { fn: "  Ana \u202e López ", email: "ana@example.com", tel: "+34 600 123 456" }, BASE),
    );
    expect(decodeSharePayload(url.slice(url.indexOf("#")))?.c).toEqual({
      fn: "Ana López",
      email: "ana@example.com",
      tel: "+34 600 123 456",
    });
  });

  it("reports an invalid contact instead of dropping it", () => {
    expect(encodeShareUrl(tape(), { fn: "Ana", email: "not an email" }, BASE)).toMatchObject({
      ok: false,
      reason: "invalid_contact",
      error: { field: "email" },
    });
    expect(encodeShareUrl(tape(), { email: "a@b.co" }, BASE)).toMatchObject({
      ok: false,
      reason: "invalid_contact",
      error: { field: "fn" },
    });
  });

  it("accepts a URL of exactly 1000 characters and refuses 1001, never truncating", () => {
    expect(MAX_SHARE_URL_LENGTH).toBe(1000);
    const small = tape();
    const baseLength = urlOf(encodeShareUrl(small, undefined, BASE)).length;
    const pad = (extra: number) => `${BASE}${"p".repeat(extra)}`;
    const room = MAX_SHARE_URL_LENGTH - baseLength;

    const atLimit = encodeShareUrl(small, undefined, pad(room));
    expect(atLimit).toMatchObject({ ok: true, length: 1000 });

    const over = encodeShareUrl(small, undefined, pad(room + 1));
    expect(over).toEqual({ ok: false, reason: "too_large", length: 1001 });
    expect(over).not.toHaveProperty("url");
  });

  it("refuses a payload that does not fit, with its length", () => {
    const big = tape({ a: ids("dz", 100, 3135556000), b: ids("dz", 100, 3135557000) });
    const result = encodeShareUrl(big, undefined, BASE);
    expect(result).toMatchObject({ ok: false, reason: "too_large" });
    if (!result.ok && result.reason === "too_large") {
      expect(result.length).toBeGreaterThan(MAX_SHARE_URL_LENGTH);
    }
  });
});

describe("decodeSharePayload: round trip", () => {
  it("decodes what encodeShareUrl produced, from `#s=…`", () => {
    const design = makeDesign({
      shell: "neon",
      dedication: "For you\nwith love",
      center_sticker: { text: "Side ★", typography: "typewriter", ink: "red" },
    });
    const source = tape({ format: "C-90", a: ["dz_1", "sc_55"], b: ["it_9"], design });
    const url = urlOf(encodeShareUrl(source, { fn: "Ana", tel: "600 123 456" }, BASE));

    expect(decodeSharePayload(url.slice(url.indexOf("#")))).toEqual({
      v: 1,
      format: "C-90",
      a: ["dz_1", "sc_55"],
      b: ["it_9"],
      d: serializeTapeDesign(design),
      c: { fn: "Ana", tel: "600 123 456" },
    });
  });

  it("decodes a tape with no Side B and no contact", () => {
    const decoded = decodeSharePayload(urlOf(encodeShareUrl(tape(), undefined, BASE)).split(BASE)[1]);
    expect(decoded).not.toBeNull();
    expect(decoded && "b" in decoded).toBe(false);
    expect(decoded && "c" in decoded).toBe(false);
  });

  it("finds `s` in `s=…`, `#s=…` and with other parameters", () => {
    const value = compressToEncodedURIComponent(JSON.stringify(validPayload()));
    expect(decodeSharePayload(`#s=${value}`)).not.toBeNull();
    expect(decodeSharePayload(`s=${value}`)).not.toBeNull();
    expect(decodeSharePayload(`#x=1&s=${value}`)).not.toBeNull();
    expect(hasShareFragment(`#s=${value}`)).toBe(true);
    expect(hasShareFragment("#other")).toBe(false);
    expect(hasShareFragment("")).toBe(false);
  });

  it("keeps `+` characters of the encoding (they are not spaces)", () => {
    // The encoding alphabet includes "+", "-" and "$". Parsing must not turn "+" into a space.
    const source = tape({ a: ids("dz", 12, 3135556123) });
    const url = urlOf(encodeShareUrl(source, undefined, BASE));
    expect(decodeSharePayload(url.slice(url.indexOf("#")))?.a).toEqual(source.side_a.map((e) => e.track_id));
  });
});

describe("decodeSharePayload: rejections", () => {
  it.each([
    ["an empty hash", ""],
    ["a hash with no `s`", "#other=1"],
    ["an empty `s`", "#s="],
    ["junk that does not decompress", "#s=!!!not-compressed!!!"],
    ["undecodable characters", "#s=%%%%"],
  ])("returns null for %s", (_name, hash) => {
    expect(decodeSharePayload(hash)).toBeNull();
  });

  it("returns null when `s` is longer than 2000 characters", () => {
    expect(MAX_SHARE_FRAGMENT_LENGTH).toBe(2000);
    expect(decodeSharePayload(`#s=${"A".repeat(2001)}`)).toBeNull();
    // A valid payload padded past the limit is refused even though the content is fine.
    const valid = compressToEncodedURIComponent(JSON.stringify(validPayload()));
    expect(decodeSharePayload(`#s=${valid}${"A".repeat(2000)}`)).toBeNull();
  });

  it("returns null when the decompressed text is too large", () => {
    const json = `${JSON.stringify(validPayload())}${" ".repeat(25_000)}`;
    const value = compressToEncodedURIComponent(json);
    expect(value.length).toBeLessThan(MAX_SHARE_FRAGMENT_LENGTH);
    expect(decodeSharePayload(`#s=${value}`)).toBeNull();
  });

  it.each([
    ["bad JSON", "{not json"],
    ["truncated JSON", '{"v":1,"format":"C-60"'],
    ["null", "null"],
    ["a number", "42"],
    ["a string", '"hello"'],
    ["an array", "[]"],
  ])("returns null for %s", (_name, json) => {
    expect(decodeSharePayload(fragment(json))).toBeNull();
  });

  it("accepts the valid baseline used below", () => {
    expect(decodeObject(validPayload())).toMatchObject({ v: 1, format: "C-60", a: ["dz_1", "dz_2"] });
  });

  it.each([
    ["a missing version", (p: Record<string, unknown>) => delete p.v],
    ["version 2", (p: Record<string, unknown>) => (p.v = 2)],
    ["version as a string", (p: Record<string, unknown>) => (p.v = "1")],
    ["a missing format", (p: Record<string, unknown>) => delete p.format],
    ["an unknown format", (p: Record<string, unknown>) => (p.format = "C-120")],
    ["a lowercase format", (p: Record<string, unknown>) => (p.format = "c-60")],
    ["a missing Side A", (p: Record<string, unknown>) => delete p.a],
    ["Side A as a string", (p: Record<string, unknown>) => (p.a = "dz_1")],
    ["Side A as an object", (p: Record<string, unknown>) => (p.a = { 0: "dz_1" })],
    ["Side B as a string", (p: Record<string, unknown>) => (p.b = "dz_9")],
    ["a missing design", (p: Record<string, unknown>) => delete p.d],
  ])("returns null for %s", (_name, mutate) => {
    const payload = validPayload();
    mutate(payload);
    expect(decodeObject(payload)).toBeNull();
  });

  it.each([
    "xx_1",
    "dz_",
    "dz1",
    "DZ_1",
    "dz_1 ",
    "dz_a-b",
    "dz_é",
    `dz_${"1".repeat(65)}`,
    "",
    "../../etc",
    "<script>",
  ])("returns null for the bad id %j", (badId) => {
    expect(decodeObject({ ...validPayload(), a: ["dz_1", badId] })).toBeNull();
    expect(decodeObject({ ...validPayload(), b: [badId] })).toBeNull();
  });

  it("returns null for ids that are not strings", () => {
    for (const bad of [1, null, {}, ["dz_1"], true]) {
      expect(decodeObject({ ...validPayload(), a: ["dz_1", bad] })).toBeNull();
    }
  });

  it("accepts 100 ids on a side and rejects 101", () => {
    expect(decodeObject({ ...validPayload(), a: ids("dz", 100) })?.a).toHaveLength(100);
    expect(decodeObject({ ...validPayload(), a: ids("dz", 101) })).toBeNull();
    expect(decodeObject({ ...validPayload(), a: ["dz_1"], b: ids("it", 100) })?.b).toHaveLength(100);
    expect(decodeObject({ ...validPayload(), a: ["dz_1"], b: ids("it", 101) })).toBeNull();
  });

  it("returns null for a track on both sides", () => {
    expect(decodeObject({ ...validPayload(), a: ["dz_1", "dz_2"], b: ["it_5", "dz_2"] })).toBeNull();
  });

  it("returns null for a track repeated on one side", () => {
    expect(decodeObject({ ...validPayload(), a: ["dz_1", "dz_1"] })).toBeNull();
    expect(decodeObject({ ...validPayload(), a: ["dz_1"], b: ["it_5", "it_5"] })).toBeNull();
  });

  it.each([
    ["an unknown schema version", (d: Record<string, any>) => (d.schema_version = 3)],
    ["a missing schema version", (d: Record<string, any>) => delete d.schema_version],
    ["an unknown template", (d: Record<string, any>) => (d.label_template = "neon_grid")],
    ["a missing spine", (d: Record<string, any>) => delete d.spine],
    ["side notes that are not an object", (d: Record<string, any>) => (d.side_notes = "x")],
    ["a non-string side note", (d: Record<string, any>) => (d.side_notes.b = 7)],
    ["an unknown spine ink", (d: Record<string, any>) => (d.spine.ink = "pink")],
    ["an unknown shell", (d: Record<string, any>) => (d.shell = "chrome")],
    ["an unknown ink", (d: Record<string, any>) => (d.j_card.ink = "pink")],
    ["an unknown typography", (d: Record<string, any>) => (d.center_sticker.typography = "comic")],
    ["a non-string title", (d: Record<string, any>) => (d.j_card.title = 5)],
    ["a missing j_card", (d: Record<string, any>) => delete d.j_card],
  ])("returns null for a design with %s", (_name, mutate) => {
    const design = validDesign() as Record<string, any>;
    mutate(design);
    expect(decodeObject({ ...validPayload(), d: design })).toBeNull();
  });

  it("sanitizes and caps design text instead of trusting it", () => {
    const design = validDesign() as Record<string, any>;
    design.j_card.title = `  ${"x".repeat(80)}\u0000 `;
    design.dedication = "a\n\n\n\n\n\nb";
    const decoded = decodeObject({ ...validPayload(), d: design });
    expect(decoded?.d.j_card.title).toBe("x".repeat(30));
    expect(decoded?.d.dedication.split("\n").length).toBeLessThanOrEqual(4);
  });
});

describe("decodeSharePayload: contact", () => {
  const withContact = (c: unknown) => decodeObject({ ...validPayload(), c });

  it("reads a valid contact and sanitizes each field", () => {
    expect(withContact({ fn: " Ana\t\tLópez\u0000 ", email: " ana@example.com ", tel: "+34 (600) 123-456" })).toMatchObject({
      c: { fn: "Ana López", email: "ana@example.com", tel: "+34 (600) 123-456" },
    });
  });

  it("accepts a name alone and drops empty optional fields", () => {
    expect(withContact({ fn: "Ana", email: "", tel: "  " })?.c).toEqual({ fn: "Ana" });
  });

  it.each([
    ["a missing name", { email: "a@b.co" }],
    ["an empty name", { fn: "   " }],
    ["a name of control characters only", { fn: "\u0000\u0001" }],
    ["a name that is not text", { fn: 5 }],
    ["a name over 60 characters", { fn: "n".repeat(61) }],
    ["an email without @", { fn: "Ana", email: "ana.example.com" }],
    ["an email with spaces", { fn: "Ana", email: "a na@example.com" }],
    ["an email without a domain dot", { fn: "Ana", email: "ana@example" }],
    ["two @", { fn: "Ana", email: "a@b@c.co" }],
    ["an email over 100 characters", { fn: "Ana", email: `${"a".repeat(96)}@b.co` }],
    ["an email that is not text", { fn: "Ana", email: { x: 1 } }],
    ["a phone with letters", { fn: "Ana", tel: "call me" }],
    ["a phone with too few digits", { fn: "Ana", tel: "+1" }],
    ["a phone over 30 characters", { fn: "Ana", tel: "1".repeat(31) }],
    ["a phone that is not text", { fn: "Ana", tel: 600123456 }],
    ["a contact that is a string", "Ana"],
    ["a contact that is an array", ["Ana"]],
    ["a contact that is null", null],
    ["an empty contact", {}],
  ])("returns null for %s", (_name, contact) => {
    expect(withContact(contact)).toBeNull();
  });

  it("accepts the maximum lengths", () => {
    const fn = "n".repeat(60);
    const email = `${"a".repeat(95)}@b.co`;
    const tel = `+${"1".repeat(29)}`;
    expect([email.length, tel.length]).toEqual([100, 30]);
    expect(withContact({ fn, email, tel })?.c).toEqual({ fn, email, tel });
  });

  it("counts code points, not UTF-16 units, for the name", () => {
    expect(withContact({ fn: "😀".repeat(60) })?.c?.fn).toBe("😀".repeat(60));
    expect(withContact({ fn: "😀".repeat(61) })).toBeNull();
  });
});

describe("decodeSharePayload: prototype pollution", () => {
  // These are JSON strings, because an object literal with `__proto__` would set the prototype.
  const polluted = () => ({}) as Record<string, unknown>;
  const design = JSON.stringify(validDesign());

  it("ignores __proto__, constructor and prototype keys at the top level", () => {
    const json =
      `{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"prototype":{"polluted":true},` +
      `"v":1,"format":"C-60","a":["dz_1"],"d":${design}}`;
    const result = decodeSharePayload(fragment(json));

    expect(result).not.toBeNull();
    expect(Object.keys(result as object).sort()).toEqual(["a", "d", "format", "v"]);
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(Object.hasOwn(result as object, "__proto__")).toBe(false);
    expect(polluted().polluted).toBeUndefined();
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("ignores them inside the design and the contact", () => {
    const dirtyDesign = design.replace(
      '"shell"',
      '"__proto__":{"polluted":true},"constructor":{"x":1},"shell"',
    );
    const json =
      `{"v":1,"format":"C-60","a":["dz_1"],"d":${dirtyDesign},` +
      `"c":{"__proto__":{"email":"evil@example.com"},"constructor":"x","fn":"Ana"}}`;
    const result = decodeSharePayload(fragment(json));

    expect(result?.c).toEqual({ fn: "Ana" });
    expect(Object.keys(result?.c ?? {})).toEqual(["fn"]);
    expect(Object.keys(result?.d ?? {}).sort()).toEqual([
      "center_sticker",
      "dedication",
      "j_card",
      "label_template",
      "schema_version",
      "shell",
      "side_notes",
      "spine",
    ]);
    expect(polluted().polluted).toBeUndefined();
  });

  it("does not read a version, format or id list through the prototype", () => {
    const json = `{"__proto__":{"v":1,"format":"C-60","a":["dz_1"],"d":${design}}}`;
    expect(decodeSharePayload(fragment(json))).toBeNull();
  });

  it("does not take a `__proto__` id list as Side B", () => {
    const json = `{"v":1,"format":"C-60","a":["dz_1"],"__proto__":{"b":["dz_2"]},"d":${design}}`;
    expect(decodeSharePayload(fragment(json))?.b).toBeUndefined();
  });
});

describe("decodeSharePayload never throws", () => {
  it("returns null for odd input", () => {
    const odd: unknown[] = [undefined, null, 5, {}, [], "#s", "#s=\u0000", "#s=\uD800", "&&&", "#s=" + "ᚠ".repeat(50)];
    for (const input of odd) {
      expect(() => decodeSharePayload(input as string)).not.toThrow();
      expect(decodeSharePayload(input as string)).toBeNull();
    }
  });

  it("returns null for random compressed text", () => {
    let seed = 7;
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    for (let i = 0; i < 200; i += 1) {
      const text = Array.from({ length: 1 + (next() % 60) }, () => String.fromCharCode(next() % 0x2fff)).join("");
      expect(decodeSharePayload(fragment(text))).toBeNull();
      expect(decodeSharePayload(`#s=${text}`)).toBeNull();
    }
  });
});

describe("the share payload and Side B languages", () => {
  it("does not carry the language selection or the entry languages", () => {
    const plain = tape({ a: ["dz_1"], b: ["dz_2", "dz_3"] });
    const withLanguages: ShareableTape & { side_b_languages: string[] } = {
      ...plain,
      side_b: plain.side_b.map((entry) => ({ ...entry, language: "es" as const })),
      side_b_languages: ["en", "es"],
    };
    const first = encodeShareUrl(plain, undefined, BASE);
    const second = encodeShareUrl(withLanguages, undefined, BASE);
    expect(second).toEqual(first);
    const url = urlOf(second);
    const decoded = decodeSharePayload(url.slice(url.indexOf("#")));
    expect(Object.keys(decoded ?? {}).sort()).toEqual(["a", "b", "d", "format", "v"]);
    expect(JSON.stringify(decoded)).not.toMatch(/language|"es"/);
  });
});
