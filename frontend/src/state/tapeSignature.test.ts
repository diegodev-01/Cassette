import { describe, expect, it } from "vitest";
import { DEFAULT_TAPE_DESIGN } from "../domain/design";
import { makeMixtape, makeTrack } from "../test/fixtures";
import { initialTapeState, type TapeState } from "./tapeReducer";
import { mixtapeSignature, stateSignature } from "./tapeSignature";

const track = (id: string) => makeTrack({ track_id: `dz_${id}` });

const state = (overrides: Partial<TapeState> = {}): TapeState => ({
  ...initialTapeState,
  sideA: [track("1"), track("2")],
  ...overrides,
});

describe("tape signature", () => {
  it("matches between a tape state and the Mixtape built from it", () => {
    const tape = state({
      format: "C-90",
      sideB: [{ track: track("8"), explainability_note: "Similar mood.", origin: "catalog" }],
    });
    const mixtape = makeMixtape({
      format: "C-90",
      side_a: [{ track_id: "dz_1" }, { track_id: "dz_2" }],
      side_b: [{ track_id: "dz_8", explainability_note: "Similar mood.", origin: "catalog" }],
    });
    expect(stateSignature(tape, DEFAULT_TAPE_DESIGN)).toBe(mixtapeSignature(mixtape));
  });

  it("ignores the tape id and the timestamps", () => {
    const a = makeMixtape({ id: "11111111-1111-4111-8111-111111111111", updated_at: "2025-01-01T00:00:00.000Z" });
    expect(mixtapeSignature(a)).toBe(mixtapeSignature(makeMixtape()));
  });

  it.each([
    ["format", state({ format: "C-90" })],
    ["Side A order", state({ sideA: [track("2"), track("1")] })],
    ["Side A tracks", state({ sideA: [track("1")] })],
    ["Side B", state({ sideB: [{ track: track("8"), explainability_note: "n", origin: "catalog" }] })],
  ])("changes with the %s", (_name, changed) => {
    expect(stateSignature(changed, DEFAULT_TAPE_DESIGN)).not.toBe(
      stateSignature(state(), DEFAULT_TAPE_DESIGN),
    );
  });

  it("changes with the design", () => {
    expect(stateSignature(state(), { ...DEFAULT_TAPE_DESIGN, shell: "neon" })).not.toBe(
      stateSignature(state(), DEFAULT_TAPE_DESIGN),
    );
  });
});
