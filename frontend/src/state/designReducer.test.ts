import { describe, expect, it } from "vitest";
import { DEFAULT_TAPE_DESIGN, codePointLength, type TapeDesign } from "../domain/design";
import { makeDesign } from "../test/fixtures";
import { designReducer, type DesignAction } from "./designReducer";

describe("designReducer", () => {
  describe("load", () => {
    it("replaces the whole design", () => {
      const saved = makeDesign({ shell: "neon", dedication: "For you" });
      expect(designReducer(DEFAULT_TAPE_DESIGN, { type: "load", design: saved })).toEqual(saved);
    });

    it("ignores a design that does not parse", () => {
      const bad = { ...DEFAULT_TAPE_DESIGN, shell: "x" } as unknown as TapeDesign;
      expect(designReducer(DEFAULT_TAPE_DESIGN, { type: "load", design: bad })).toBe(
        DEFAULT_TAPE_DESIGN,
      );
    });
  });

  it("setShell changes the shell", () => {
    const next = designReducer(DEFAULT_TAPE_DESIGN, { type: "setShell", shell: "gold" });
    expect(next.shell).toBe("gold");
    expect(next.j_card).toBe(DEFAULT_TAPE_DESIGN.j_card);
  });

  it.each(["clear_90s", "matte_black", "bone_white", "neon", "gold"] as const)(
    "setShell accepts %s",
    (shell) => {
      const state = makeDesign({ shell: shell === "neon" ? "gold" : "neon" });
      expect(designReducer(state, { type: "setShell", shell }).shell).toBe(shell);
    },
  );

  it.each(["j_card", "center_sticker"] as const)("sets typography and ink of %s", (label) => {
    const other = label === "j_card" ? "center_sticker" : "j_card";
    const a = designReducer(DEFAULT_TAPE_DESIGN, {
      type: "setLabelTypography",
      label,
      typography: "pencil",
    });
    const b = designReducer(a, { type: "setLabelInk", label, ink: "green" });
    expect(b[label]).toMatchObject({ typography: "pencil", ink: "green" });
    expect(b[other]).toBe(DEFAULT_TAPE_DESIGN[other]);
  });

  it("setLabelText edits the title of the J-Card and the text of the sticker", () => {
    const a = designReducer(DEFAULT_TAPE_DESIGN, {
      type: "setLabelText",
      label: "j_card",
      text: "Road trip",
    });
    const b = designReducer(a, { type: "setLabelText", label: "center_sticker", text: "Side A" });
    expect(b.j_card.title).toBe("Road trip");
    expect(b.center_sticker.text).toBe("Side A");
  });

  it("setLabelText keeps a typed space and trailing space", () => {
    const a = designReducer(DEFAULT_TAPE_DESIGN, {
      type: "setLabelText",
      label: "j_card",
      text: "Road ",
    });
    expect(a.j_card.title).toBe("Road ");
  });

  it("setLabelText caps by code points per label", () => {
    const a = designReducer(DEFAULT_TAPE_DESIGN, {
      type: "setLabelText",
      label: "j_card",
      text: "😀".repeat(60),
    });
    const b = designReducer(a, {
      type: "setLabelText",
      label: "center_sticker",
      text: "😀".repeat(60),
    });
    expect(codePointLength(b.j_card.title)).toBe(40);
    expect(codePointLength(b.center_sticker.text)).toBe(24);
  });

  it("setLabelText turns line breaks into spaces (single line)", () => {
    const a = designReducer(DEFAULT_TAPE_DESIGN, {
      type: "setLabelText",
      label: "center_sticker",
      text: "a\nb",
    });
    expect(a.center_sticker.text).toBe("a b");
  });

  it("setDedication keeps line breaks and a trailing newline", () => {
    const a = designReducer(DEFAULT_TAPE_DESIGN, { type: "setDedication", text: "Hi\n" });
    expect(a.dedication).toBe("Hi\n");
  });

  it("setDedication caps lines and code points", () => {
    const lines = designReducer(DEFAULT_TAPE_DESIGN, {
      type: "setDedication",
      text: "1\n2\n3\n4\n5",
    });
    expect(lines.dedication).toBe("1\n2\n3\n4");
    const long = designReducer(DEFAULT_TAPE_DESIGN, {
      type: "setDedication",
      text: "😀".repeat(300),
    });
    expect(codePointLength(long.dedication)).toBe(140);
  });

  describe("invalid or no-op actions return the same state object", () => {
    const state: TapeDesign = makeDesign({
      shell: "neon",
      j_card: { title: "x", typography: "pencil", ink: "red" },
      center_sticker: { text: "y", typography: "pencil", ink: "red" },
      dedication: "z",
    });
    const bad = (action: unknown) => action as DesignAction;

    it.each([
      ["unknown shell", bad({ type: "setShell", shell: "chrome" })],
      ["same shell", { type: "setShell", shell: "neon" }],
      ["unknown label", bad({ type: "setLabelTypography", label: "back", typography: "pencil" })],
      ["unknown typography", bad({ type: "setLabelTypography", label: "j_card", typography: "x" })],
      ["same typography", { type: "setLabelTypography", label: "j_card", typography: "pencil" }],
      ["unknown ink", bad({ type: "setLabelInk", label: "j_card", ink: "#fff" })],
      ["same ink", { type: "setLabelInk", label: "center_sticker", ink: "red" }],
      ["unknown label for ink", bad({ type: "setLabelInk", label: "x", ink: "red" })],
      ["text of wrong type", bad({ type: "setLabelText", label: "j_card", text: 5 })],
      ["unknown label for text", bad({ type: "setLabelText", label: "x", text: "a" })],
      ["same text", { type: "setLabelText", label: "j_card", text: "x" }],
      ["dedication of wrong type", bad({ type: "setDedication", text: null })],
      ["same dedication", { type: "setDedication", text: "z" }],
      ["unknown action", bad({ type: "nope" })],
    ] as [string, DesignAction][])("%s", (_name, action) => {
      expect(designReducer(state, action)).toBe(state);
    });
  });

  it("does not mutate the previous state", () => {
    const before = JSON.stringify(DEFAULT_TAPE_DESIGN);
    designReducer(DEFAULT_TAPE_DESIGN, { type: "setLabelText", label: "j_card", text: "a" });
    designReducer(DEFAULT_TAPE_DESIGN, { type: "setDedication", text: "a" });
    expect(JSON.stringify(DEFAULT_TAPE_DESIGN)).toBe(before);
  });
});
