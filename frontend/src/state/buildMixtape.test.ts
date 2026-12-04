import { describe, expect, it } from "vitest";
import { DEFAULT_TAPE_DESIGN } from "../domain/design";
import { parseMixtape } from "../domain/mixtape";
import { makeDesign, makeMixtape, makeTrack } from "../test/fixtures";
import { buildMixtape } from "./buildMixtape";
import { initialTapeState, type TapeState } from "./tapeReducer";

const NOW = new Date("2024-06-01T10:30:00.000Z");

const state: TapeState = {
  ...initialTapeState,
  format: "C-90",
  sideA: [makeTrack({ track_id: "dz_1" }), makeTrack({ track_id: "it_2" })],
  sideB: [{ track: makeTrack({ track_id: "dz_3" }), explainability_note: "Because.", origin: "catalog" }],
};

describe("buildMixtape", () => {
  it("builds a valid new mixtape with a UUID and equal timestamps", () => {
    const tape = buildMixtape(state, DEFAULT_TAPE_DESIGN, undefined, NOW);
    expect(tape.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(tape.created_at).toBe(NOW.toISOString());
    expect(tape.updated_at).toBe(NOW.toISOString());
    expect(tape.schema_version).toBe(1);
    expect(parseMixtape(tape)).toEqual(tape);
  });

  it("keeps only references: ids on Side A, ids and notes on Side B", () => {
    const tape = buildMixtape(state, DEFAULT_TAPE_DESIGN, undefined, NOW);
    expect(tape.format).toBe("C-90");
    expect(tape.side_a).toEqual([{ track_id: "dz_1" }, { track_id: "it_2" }]);
    expect(tape.side_b).toEqual([{ track_id: "dz_3", explainability_note: "Because.", origin: "catalog" }]);
    expect(JSON.stringify(tape)).not.toContain("playback");
    expect(JSON.stringify(tape)).not.toContain("cdnt-preview");
  });

  it("keeps the origin of each Side B entry", () => {
    const mixed: TapeState = {
      ...state,
      sideB: [
        { track: makeTrack({ track_id: "dz_3" }), explainability_note: "a", origin: "catalog" },
        { track: makeTrack({ track_id: "dz_4" }), explainability_note: "b", origin: "live" },
      ],
    };
    const tape = buildMixtape(mixed, DEFAULT_TAPE_DESIGN, undefined, NOW);
    expect(tape.side_b.map((entry) => entry.origin)).toEqual(["catalog", "live"]);
    expect(parseMixtape(tape)).toEqual(tape);
  });

  it("has an empty side_b when there is no Side B", () => {
    expect(buildMixtape({ ...state, sideB: [] }, DEFAULT_TAPE_DESIGN, undefined, NOW).side_b).toEqual([]);
  });

  it("serializes (sanitizes) the design", () => {
    const design = makeDesign({ dedication: "  hello \r\n world  " });
    expect(buildMixtape(state, design, undefined, NOW).design.dedication).toBe("hello\nworld");
  });

  it("keeps id and created_at of an existing tape, and bumps updated_at", () => {
    const existing = makeMixtape({ created_at: "2023-01-01T00:00:00.000Z" });
    const tape = buildMixtape(state, DEFAULT_TAPE_DESIGN, existing, NOW);
    expect(tape.id).toBe(existing.id);
    expect(tape.created_at).toBe("2023-01-01T00:00:00.000Z");
    expect(tape.updated_at).toBe(NOW.toISOString());
  });

  it("falls back to the open tape id when the stored record is gone", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(buildMixtape({ ...state, tapeId: id }, DEFAULT_TAPE_DESIGN, undefined, NOW).id).toBe(id);
  });
});

describe("buildMixtape: Side B languages", () => {
  it("saves the selection and the language of each Side B entry", () => {
    const tape = buildMixtape(
      {
        ...state,
        sideBLanguages: ["en", "es"],
        sideB: [
          { track: makeTrack({ track_id: "dz_3" }), explainability_note: "a", origin: "live", language: "es" },
          { track: makeTrack({ track_id: "dz_4" }), explainability_note: "b", origin: "live", language: null },
          { track: makeTrack({ track_id: "dz_5" }), explainability_note: "c", origin: "catalog" },
        ],
      },
      DEFAULT_TAPE_DESIGN,
      undefined,
      NOW,
    );
    expect(tape.side_b_languages).toEqual(["en", "es"]);
    expect(tape.side_b.map((entry) => entry.language)).toEqual(["es", undefined, undefined]);
    expect(tape.side_b[1]).not.toHaveProperty("language");
    expect(parseMixtape(JSON.parse(JSON.stringify(tape)))).toEqual(tape);
  });

  it("writes no selection for any language, so the record keeps its older shape", () => {
    const tape = buildMixtape(state, DEFAULT_TAPE_DESIGN, undefined, NOW);
    expect(tape).not.toHaveProperty("side_b_languages");
    expect(Object.keys(tape).sort()).toEqual([
      "created_at", "design", "format", "id", "schema_version", "side_a", "side_b", "updated_at",
    ]);
  });
});
