import { describe, expect, it } from "vitest";
import { DEFAULT_TAPE_DESIGN } from "./design";
import { parseMixtape } from "./mixtape";
import { makeMixtape } from "../test/fixtures";

const ids = (count: number, prefix = "dz") =>
  Array.from({ length: count }, (_, i) => ({ track_id: `${prefix}_${i + 1}` }));

describe("parseMixtape", () => {
  it("round-trips a valid mixtape through JSON", () => {
    const tape = makeMixtape({
      format: "C-90",
      side_b: [{ track_id: "it_9", explainability_note: "Similar mood.", origin: "catalog" }],
    });
    expect(parseMixtape(JSON.parse(JSON.stringify(tape)))).toEqual(tape);
  });

  it("keeps a live origin through JSON", () => {
    const tape = makeMixtape({
      side_b: [
        { track_id: "dz_8", explainability_note: "Live pick.", origin: "live" },
        { track_id: "dz_9", explainability_note: "Similar mood.", origin: "catalog" },
      ],
    });
    expect(parseMixtape(JSON.parse(JSON.stringify(tape)))?.side_b.map((e) => e.origin)).toEqual([
      "live",
      "catalog",
    ]);
  });

  it("reads the legacy discovery origin as live", () => {
    const old = {
      ...makeMixtape(),
      side_b: [{ track_id: "dz_8", explainability_note: "Fresh pick: more.", origin: "discovery" }],
    };
    expect(parseMixtape(old)?.side_b[0].origin).toBe("live");
  });

  it("reads an older tape without origin as catalog", () => {
    const old = {
      ...makeMixtape(),
      side_b: [{ track_id: "dz_8", explainability_note: "Similar mood." }],
    };
    expect(parseMixtape(old)?.side_b).toEqual([
      { track_id: "dz_8", explainability_note: "Similar mood.", origin: "catalog" },
    ]);
  });

  it.each([["Discovery"], ["Live"], ["fresh"], [""], [null], [1], [{}], [["live"]], [["discovery"]]])(
    "reads an unknown origin (%j) as catalog",
    (origin) => {
      const tape = {
        ...makeMixtape(),
        side_b: [{ track_id: "dz_8", explainability_note: "n", origin }],
      };
      expect(parseMixtape(tape)?.side_b[0].origin).toBe("catalog");
    },
  );

  it("accepts a tape without Side B and treats a missing side_b as none", () => {
    expect(parseMixtape(makeMixtape())?.side_b).toEqual([]);
    const { side_b: _omitted, ...raw } = makeMixtape();
    expect(parseMixtape(raw)?.side_b).toEqual([]);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a string", "tape"],
    ["an array", []],
    ["a number", 7],
  ])("returns null for %s", (_name, value) => expect(parseMixtape(value)).toBeNull());

  it("rejects an unknown schema_version", () => {
    expect(parseMixtape({ ...makeMixtape(), schema_version: 2 })).toBeNull();
    expect(parseMixtape({ ...makeMixtape(), schema_version: undefined })).toBeNull();
  });

  it("rejects a bad id, format or date", () => {
    expect(parseMixtape({ ...makeMixtape(), id: "not-a-uuid" })).toBeNull();
    expect(parseMixtape({ ...makeMixtape(), id: 5 })).toBeNull();
    expect(parseMixtape({ ...makeMixtape(), format: "C-120" })).toBeNull();
    expect(parseMixtape({ ...makeMixtape(), created_at: "yesterday" })).toBeNull();
    expect(parseMixtape({ ...makeMixtape(), updated_at: 1700000000 })).toBeNull();
  });

  it("rejects an invalid track_id on either side", () => {
    expect(parseMixtape({ ...makeMixtape(), side_a: [{ track_id: "nope" }] })).toBeNull();
    expect(
      parseMixtape({ ...makeMixtape(), side_b: [{ track_id: "xx_1", explainability_note: "n", origin: "catalog" }] }),
    ).toBeNull();
  });

  it("rejects a Side B entry without a string note", () => {
    expect(parseMixtape({ ...makeMixtape(), side_b: [{ track_id: "dz_1" }] })).toBeNull();
    expect(
      parseMixtape({ ...makeMixtape(), side_b: [{ track_id: "dz_1", explainability_note: 3 }] }),
    ).toBeNull();
  });

  it("allows exactly 100 tracks per side and rejects 101", () => {
    expect(parseMixtape(makeMixtape({ side_a: ids(100) }))?.side_a).toHaveLength(100);
    expect(parseMixtape(makeMixtape({ side_a: ids(101) }))).toBeNull();
    const sideB = ids(101, "it").map((e) => ({ ...e, explainability_note: "n", origin: "catalog" as const }));
    expect(parseMixtape(makeMixtape({ side_b: sideB }))).toBeNull();
  });

  it("rejects an invalid design", () => {
    expect(parseMixtape({ ...makeMixtape(), design: { ...DEFAULT_TAPE_DESIGN, shell: "x" } })).toBeNull();
    expect(parseMixtape({ ...makeMixtape(), design: undefined })).toBeNull();
  });

  it("sanitizes the design text and the notes", () => {
    const parsed = parseMixtape({
      ...makeMixtape(),
      design: { ...DEFAULT_TAPE_DESIGN, j_card: { ...DEFAULT_TAPE_DESIGN.j_card, title: "  Hi\u202E  there " } },
      side_b: [{ track_id: "dz_5", explainability_note: " a\u0000b\n c ", origin: "catalog" }],
    });
    expect(parsed?.design.j_card.title).toBe("Hi there");
    expect(parsed?.side_b[0].explainability_note).toBe("ab c");
  });

  it("strips playback keys at every level", () => {
    const parsed = parseMixtape({
      ...makeMixtape(),
      playback: { type: "preview", url: "https://x/a.mp3" },
      side_a: [{ track_id: "dz_1", playback: { type: "preview", url: "https://x/a.mp3" } }],
      side_b: [
        { track_id: "dz_2", explainability_note: "n", playback: { type: "stream", url: "https://x/b" } },
      ],
    });
    expect(parsed).not.toBeNull();
    expect(JSON.stringify(parsed)).not.toContain("playback");
    expect(JSON.stringify(parsed)).not.toContain("https://x");
  });

  it("keeps the first of a repeated track_id on a side", () => {
    const parsed = parseMixtape(
      makeMixtape({ side_a: [{ track_id: "dz_1" }, { track_id: "dz_2" }, { track_id: "dz_1" }] }),
    );
    expect(parsed?.side_a.map((e) => e.track_id)).toEqual(["dz_1", "dz_2"]);
  });

  it("never throws on hostile input", () => {
    const hostile = {
      get schema_version(): number {
        throw new Error("boom");
      },
    };
    expect(parseMixtape(hostile)).toBeNull();
    expect(parseMixtape({ ...makeMixtape(), side_a: [null] })).toBeNull();
    expect(parseMixtape({ ...makeMixtape(), side_a: "dz_1" })).toBeNull();
  });
});

describe("parseMixtape: Side B languages", () => {
  it("reads a tape saved before the field existed as any language", () => {
    const old = makeMixtape();
    expect("side_b_languages" in old).toBe(false);
    const parsed = parseMixtape(JSON.parse(JSON.stringify(old)));
    expect(parsed).not.toBeNull();
    expect(parsed?.side_b_languages).toBeUndefined();
    expect(parsed?.schema_version).toBe(1);
  });

  it("round-trips a selection through JSON, in display order", () => {
    const tape = makeMixtape({ side_b_languages: ["en", "es"] });
    expect(parseMixtape(JSON.parse(JSON.stringify(tape)))).toEqual(tape);
    const unordered = { ...makeMixtape(), side_b_languages: ["es", "en"] };
    expect(parseMixtape(unordered)?.side_b_languages).toEqual(["en", "es"]);
  });

  it("treats an empty selection as any language, and does not keep the key", () => {
    const parsed = parseMixtape({ ...makeMixtape(), side_b_languages: [] });
    expect(parsed).not.toBeNull();
    expect(parsed?.side_b_languages).toBeUndefined();
  });

  it.each([
    ["an unknown code", ["es", "xx"]],
    ["a repeated code", ["es", "es"]],
    ["a string", "es"],
    ["an object", { es: true }],
    ["null", null],
    ["a number inside", ["es", 1]],
    ["more than 12 codes", ["en", "es", "pt", "fr", "it", "de", "ja", "ko", "zh", "ru", "ar", "hi", "en"]],
  ])("reads %s as any language without rejecting the tape", (_name, value) => {
    const parsed = parseMixtape({ ...makeMixtape(), side_b_languages: value });
    expect(parsed).not.toBeNull();
    expect(parsed?.side_b_languages).toBeUndefined();
  });

  it("keeps the language of a Side B entry, and drops an invalid or missing one", () => {
    const parsed = parseMixtape({
      ...makeMixtape(),
      side_b: [
        { track_id: "dz_1", explainability_note: "a", origin: "live", language: "es" },
        { track_id: "dz_2", explainability_note: "b", origin: "live", language: "xx" },
        { track_id: "dz_3", explainability_note: "c", origin: "live", language: null },
        { track_id: "dz_4", explainability_note: "d", origin: "live" },
      ],
    });
    expect(parsed?.side_b.map((e) => e.language)).toEqual(["es", undefined, undefined, undefined]);
    expect(parsed?.side_b[1]).not.toHaveProperty("language");
  });
});

describe("parseMixtape: stored design versions", () => {
  const v1Design = () => ({
    schema_version: 1,
    shell: "gold",
    j_card: { title: "Night drive", typography: "pencil", ink: "blue" },
    center_sticker: { text: "Side A", typography: "typewriter", ink: "red" },
    dedication: "For Ana",
  });

  it("migrates a stored version 1 design to version 2 on read, with defaults", () => {
    const parsed = parseMixtape({ ...makeMixtape(), design: v1Design() });
    expect(parsed?.design).toEqual({
      schema_version: 2,
      shell: "gold",
      label_template: "classic_lined",
      j_card: { title: "Night drive", typography: "pencil", ink: "blue" },
      center_sticker: { text: "Side A", typography: "typewriter", ink: "red" },
      spine: { text: "", typography: "printed", ink: "black" },
      side_notes: { a: "", b: "" },
      dedication: "For Ana",
    });
  });

  it("keeps the tape record at its own version: only the design is migrated", () => {
    const parsed = parseMixtape({ ...makeMixtape(), design: v1Design() });
    expect(parsed?.schema_version).toBe(1);
  });

  it("round-trips a version 2 design with every new field", () => {
    const tape = makeMixtape({
      design: {
        ...DEFAULT_TAPE_DESIGN,
        label_template: "retro_stripe",
        spine: { text: "Summer", typography: "marker", ink: "red" },
        side_notes: { a: "Day", b: "Night" },
      },
    });
    expect(parseMixtape(JSON.parse(JSON.stringify(tape)))).toEqual(tape);
  });

  it("rejects a stored design with an unknown version", () => {
    expect(parseMixtape({ ...makeMixtape(), design: { ...v1Design(), schema_version: 3 } })).toBeNull();
  });

  it("rejects a version 2 design that lost its new fields", () => {
    const { spine: _spine, ...broken } = DEFAULT_TAPE_DESIGN;
    expect(parseMixtape({ ...makeMixtape(), design: broken })).toBeNull();
  });
});

