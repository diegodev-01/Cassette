import { fireEvent, render, screen } from "@testing-library/react";
import { useReducer } from "react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_TAPE_DESIGN } from "../domain/design";
import { designReducer } from "../state/designReducer";
import { ShellSelector } from "./ShellSelector";
import { TapePreview } from "./TapePreview";

const NAMES = ["Clear plastic 90s", "Matte black", "Bone white", "Neon Edition", "Gold Edition"];

function Harness() {
  const [design, dispatch] = useReducer(designReducer, DEFAULT_TAPE_DESIGN);
  return (
    <>
      <ShellSelector shell={design.shell} onChange={(shell) => dispatch({ type: "setShell", shell })} />
      <TapePreview design={design} />
    </>
  );
}

describe("ShellSelector", () => {
  it("is a fieldset with a legend and one native radio per shell", () => {
    render(<ShellSelector shell="clear_90s" onChange={() => {}} />);
    const group = screen.getByRole("group", { name: /cassette shell/i });
    expect(group.tagName).toBe("FIELDSET");
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => (r as HTMLInputElement).type)).toEqual(Array(5).fill("radio"));
    expect(radios.map((r) => r.getAttribute("name"))).toEqual(Array(5).fill("cassette-shell"));
    for (const name of NAMES) expect(screen.getByRole("radio", { name })).toBeInTheDocument();
  });

  it("checks the current shell", () => {
    render(<ShellSelector shell="neon" onChange={() => {}} />);
    expect(screen.getByRole("radio", { name: "Neon Edition" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Gold Edition" })).not.toBeChecked();
  });

  it("calls onChange with the enum value", () => {
    const onChange = vi.fn();
    render(<ShellSelector shell="clear_90s" onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: "Matte black" }));
    expect(onChange).toHaveBeenCalledWith("matte_black");
  });

  it("keeps radios in the tab order and selects on the Space activation (a click)", () => {
    render(<Harness />);
    const gold = screen.getByRole("radio", { name: "Gold Edition" });
    // Native radios are focusable and are never given a negative tabindex.
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio).not.toBeDisabled();
      expect(radio.getAttribute("tabindex")).toBeNull();
    }
    gold.focus();
    expect(gold).toHaveFocus();
    // jsdom does not turn Space into a click, but browsers do for a focused radio.
    fireEvent.click(gold);
    expect(gold).toBeChecked();
    expect(gold).toHaveFocus();
  });
});

describe("shell selection updates the preview", () => {
  const cases = [
    ["Clear plastic 90s", "clear_90s"],
    ["Matte black", "matte_black"],
    ["Bone white", "bone_white"],
    ["Neon Edition", "neon"],
    ["Gold Edition", "gold"],
  ] as const;

  it("starts with the clear 90s shell", () => {
    const { container } = render(<Harness />);
    expect(container.querySelector("figure")).toHaveAttribute("data-shell", "clear_90s");
    expect(screen.getByText(/Clear plastic 90s shell/)).toBeInTheDocument();
  });

  it.each(cases)("selecting %s shows the %s shell", (name, id) => {
    const { container } = render(<Harness />);
    // Start from a different shell so the change is observable for every case.
    fireEvent.click(screen.getByRole("radio", { name: id === "neon" ? "Gold Edition" : "Neon Edition" }));
    fireEvent.click(screen.getByRole("radio", { name }));
    expect(container.querySelector("figure")).toHaveAttribute("data-shell", id);
    expect(screen.getByText(new RegExp(`${name} shell`))).toBeInTheDocument();
    expect(screen.getByRole("radio", { name })).toBeChecked();
  });
});
