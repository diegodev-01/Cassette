import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

  it("calls onChange with the enum value", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ShellSelector shell="clear_90s" onChange={onChange} />);
    await user.click(screen.getByRole("radio", { name: "Matte black" }));
    expect(onChange).toHaveBeenCalledWith("matte_black");
  });
});

describe("ShellSelector keyboard", () => {
  // user-event emulates what browsers do for radios (one tab stop per group, arrows move and
  // select, Space selects). jsdom does none of this by itself.
  const renderWithNeighbours = () =>
    render(
      <>
        <button>before</button>
        <Harness />
        <button>after</button>
      </>,
    );
  const radio = (name: string) => screen.getByRole("radio", { name });

  it("keeps the radios native and focusable, with no negative tabindex", () => {
    render(<Harness />);
    for (const r of screen.getAllByRole("radio")) {
      expect(r).not.toBeDisabled();
      expect(r.getAttribute("tabindex")).toBeNull();
    }
  });

  it("Tab enters the group once, on the checked radio, and the next Tab leaves it", async () => {
    const user = userEvent.setup();
    renderWithNeighbours();
    await user.tab();
    expect(screen.getByRole("button", { name: "before" })).toHaveFocus();
    await user.tab();
    expect(radio("Clear plastic 90s")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "after" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(radio("Clear plastic 90s")).toHaveFocus();
  });

  it("Tab lands on the checked radio, not the first one", async () => {
    const user = userEvent.setup();
    renderWithNeighbours();
    await user.click(radio("Neon Edition"));
    await user.click(screen.getByRole("button", { name: "before" }));
    await user.tab();
    expect(radio("Neon Edition")).toHaveFocus();
  });

  it("ArrowRight and ArrowDown move focus and selection forward, and the preview follows", async () => {
    const user = userEvent.setup();
    const { container } = renderWithNeighbours();
    await user.tab();
    await user.tab();
    await user.keyboard("{ArrowRight}");
    expect(radio("Matte black")).toHaveFocus();
    expect(radio("Matte black")).toBeChecked();
    expect(radio("Clear plastic 90s")).not.toBeChecked();
    expect(container.querySelector("figure")).toHaveAttribute("data-shell", "matte_black");
    await user.keyboard("{ArrowDown}");
    expect(radio("Bone white")).toHaveFocus();
    expect(radio("Bone white")).toBeChecked();
    expect(container.querySelector("figure")).toHaveAttribute("data-shell", "bone_white");
  });

  it("ArrowLeft and ArrowUp move focus and selection back", async () => {
    const user = userEvent.setup();
    const { container } = renderWithNeighbours();
    await user.click(radio("Neon Edition"));
    await user.keyboard("{ArrowLeft}");
    expect(radio("Bone white")).toBeChecked();
    await user.keyboard("{ArrowUp}");
    expect(radio("Matte black")).toBeChecked();
    expect(radio("Matte black")).toHaveFocus();
    expect(container.querySelector("figure")).toHaveAttribute("data-shell", "matte_black");
  });

  it("wraps around at both ends", async () => {
    const user = userEvent.setup();
    renderWithNeighbours();
    await user.tab();
    await user.tab();
    await user.keyboard("{ArrowLeft}");
    expect(radio("Gold Edition")).toBeChecked();
    expect(radio("Gold Edition")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(radio("Clear plastic 90s")).toBeChecked();
  });

  it("Space selects the focused radio", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ShellSelector shell="clear_90s" onChange={onChange} />);
    // Focus an unchecked radio directly: Space on the checked one changes nothing.
    act(() => radio("Gold Edition").focus());
    await user.keyboard(" ");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("gold");
  });

  it("Space selects the focused radio in the full editor and keeps the focus on it", async () => {
    const user = userEvent.setup();
    const { container } = render(<Harness />);
    act(() => radio("Gold Edition").focus());
    await user.keyboard("[Space]");
    expect(radio("Gold Edition")).toBeChecked();
    expect(radio("Gold Edition")).toHaveFocus();
    expect(container.querySelector("figure")).toHaveAttribute("data-shell", "gold");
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

  it.each(cases)("selecting %s shows the %s shell", async (name, id) => {
    const user = userEvent.setup();
    const { container } = render(<Harness />);
    // Start from a different shell so the change is observable for every case.
    await user.click(screen.getByRole("radio", { name: id === "neon" ? "Gold Edition" : "Neon Edition" }));
    await user.click(screen.getByRole("radio", { name }));
    expect(container.querySelector("figure")).toHaveAttribute("data-shell", id);
    expect(screen.getByText(new RegExp(`${name} shell`))).toBeInTheDocument();
    expect(screen.getByRole("radio", { name })).toBeChecked();
  });
});
