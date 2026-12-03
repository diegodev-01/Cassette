import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { TapeFormat } from "../domain/tape";
import { makeTrack } from "../test/fixtures";
import type { Track } from "../types/track";
import { FormatSelector } from "./FormatSelector";

function Harness({
  initial = "C-60",
  sideA = [],
  sideB = [],
  onChange = () => {},
}: {
  initial?: TapeFormat;
  sideA?: Track[];
  sideB?: Track[];
  onChange?: (format: TapeFormat) => void;
}) {
  const [format, setFormat] = useState<TapeFormat>(initial);
  return (
    <>
      <button>before</button>
      <FormatSelector
        format={format}
        sideA={sideA}
        sideB={sideB}
        onChange={(next) => {
          onChange(next);
          setFormat(next);
        }}
      />
      <button>after</button>
    </>
  );
}

const radio = (name: RegExp) => screen.getByRole("radio", { name });
// 31:40 on Side A: fits C-90 (45:00) but not C-60 (30:00).
const longSideA = [makeTrack({ track_id: "dz_1", duration_sec: 1900 })];

// user-event emulates what browsers do for radios (one tab stop per group, arrows move and
// select, Space selects, disabled radios are skipped). jsdom does none of this by itself.
describe("FormatSelector keyboard", () => {
  it("is a fieldset with a legend and native radios", () => {
    render(<Harness />);
    expect(screen.getByRole("group", { name: "Tape format" }).tagName).toBe("FIELDSET");
    for (const r of screen.getAllByRole("radio")) {
      expect((r as HTMLInputElement).type).toBe("radio");
      expect(r.getAttribute("tabindex")).toBeNull();
    }
  });

  it("Tab enters the group once, on the checked radio, and the next Tab leaves it", async () => {
    const user = userEvent.setup();
    render(<Harness initial="C-90" />);
    await user.tab();
    expect(screen.getByRole("button", { name: "before" })).toHaveFocus();
    await user.tab();
    expect(radio(/c-90/i)).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "after" })).toHaveFocus();
  });

  it("arrow keys move focus and selection and call onChange", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.tab();
    await user.tab();
    expect(radio(/c-60/i)).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(radio(/c-90/i)).toHaveFocus();
    expect(radio(/c-90/i)).toBeChecked();
    expect(radio(/c-60/i)).not.toBeChecked();
    expect(onChange).toHaveBeenLastCalledWith("C-90");
    await user.keyboard("{ArrowUp}");
    expect(radio(/c-60/i)).toBeChecked();
    expect(onChange).toHaveBeenLastCalledWith("C-60");
    await user.keyboard("{ArrowLeft}");
    expect(radio(/c-90/i)).toBeChecked();
    await user.keyboard("{ArrowDown}");
    expect(radio(/c-60/i)).toBeChecked();
    expect(onChange).toHaveBeenCalledTimes(4);
  });

  it("Space selects the focused radio", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    // Focus an unchecked radio directly: Space on the checked one changes nothing.
    act(() => radio(/c-90/i).focus());
    await user.keyboard(" ");
    expect(radio(/c-90/i)).toBeChecked();
    expect(radio(/c-90/i)).toHaveFocus();
    expect(onChange).toHaveBeenCalledWith("C-90");
  });

  it("skips a disabled radio: arrows keep C-90 selected while Side A overflows C-60", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness initial="C-90" sideA={longSideA} onChange={onChange} />);
    expect(radio(/c-60/i)).toBeDisabled();
    await user.tab();
    await user.tab();
    expect(radio(/c-90/i)).toHaveFocus();
    await user.keyboard("{ArrowLeft}{ArrowRight}{ArrowUp}{ArrowDown}");
    expect(radio(/c-90/i)).toBeChecked();
    expect(radio(/c-60/i)).not.toBeChecked();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("describes the disabled radio with the reason", () => {
    render(<Harness initial="C-90" sideA={longSideA} />);
    expect(radio(/c-60/i)).toHaveAccessibleDescription("Side A is 31:40, over the 30:00 limit");
  });
});

describe("FormatSelector with Side B", () => {
  it("blocks a format that Side B does not fit, and says it is Side B", () => {
    render(<Harness initial="C-90" sideA={[makeTrack({ track_id: "dz_1", duration_sec: 600 })]} sideB={longSideA} />);
    const c60 = radio(/c-60/i);
    expect(c60).toBeDisabled();
    expect(c60).toHaveAccessibleDescription("Side B is 31:40, over the 30:00 limit");
    expect(radio(/c-90/i)).toBeEnabled();
  });

  it("does not block a format when both sides fit", () => {
    render(<Harness initial="C-90" sideA={[makeTrack({ duration_sec: 600 })]} sideB={[makeTrack({ track_id: "dz_2", duration_sec: 600 })]} />);
    expect(radio(/c-60/i)).toBeEnabled();
  });
});
