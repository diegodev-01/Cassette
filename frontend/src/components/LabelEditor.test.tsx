import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useReducer } from "react";
import { describe, expect, it } from "vitest";
import { DEFAULT_TAPE_DESIGN, DESIGN_LIMITS, type LabelId } from "../domain/design";
import { designReducer } from "../state/designReducer";
import { INKS } from "../themes/ink";
import { TYPOGRAPHIES } from "../themes/typography";
import { JCardPreview } from "./JCardPreview";
import { LabelEditor } from "./LabelEditor";
import { TapePreview } from "./TapePreview";

function Editor({ label }: { label: LabelId }) {
  const [design, dispatch] = useReducer(designReducer, DEFAULT_TAPE_DESIGN);
  const value = design[label];
  const text = "title" in value ? value.title : value.text;
  return (
    <>
      <LabelEditor
        label={label}
        heading={label === "j_card" ? "J-Card" : "Center sticker"}
        textLabel={label === "j_card" ? "J-Card title" : "Sticker text"}
        text={text}
        typography={value.typography}
        ink={value.ink}
        onTextChange={(next) => dispatch({ type: "setLabelText", label, text: next })}
        onTypographyChange={(typography) => dispatch({ type: "setLabelTypography", label, typography })}
        onInkChange={(ink) => dispatch({ type: "setLabelInk", label, ink })}
      />
      <TapePreview design={design} />
      <JCardPreview design={design} />
    </>
  );
}

const field = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
const radio = (name: string) => screen.getByRole("radio", { name });

describe("LabelEditor", () => {
  it("labels the field and links the counter with aria-describedby", () => {
    render(<Editor label="center_sticker" />);
    const input = screen.getByRole("textbox", { name: "Sticker text" });
    expect(input).toHaveAccessibleDescription("0 / 20 characters");
    expect(screen.getByRole("group", { name: "Center sticker" })).toBeInTheDocument();
  });

  it("uses native radios inside fieldsets with legends", () => {
    render(<Editor label="j_card" />);
    for (const name of ["J-Card typography", "J-Card ink"]) {
      expect(screen.getByRole("group", { name }).tagName).toBe("FIELDSET");
    }
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(8);
    for (const r of radios) expect((r as HTMLInputElement).type).toBe("radio");
    for (const label of ["Marker", "Typewriter", "Pencil", "Printed", "Black", "Blue", "Red", "Green"]) {
      expect(radio(label)).toBeInTheDocument();
    }
  });

  it("keeps the radios of the two editors apart", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Editor label="j_card" />
        <Editor label="center_sticker" />
      </>,
    );
    const j = within(screen.getByRole("group", { name: "J-Card typography" }));
    await user.click(j.getByRole("radio", { name: "Pencil" }));
    const s = within(screen.getByRole("group", { name: "Center sticker typography" }));
    expect(j.getByRole("radio", { name: "Pencil" })).toBeChecked();
    expect(s.getByRole("radio", { name: "Marker" })).toBeChecked();
  });

  it("updates the sticker preview as the user edits text, typography and ink", async () => {
    const user = userEvent.setup();
    render(<Editor label="center_sticker" />);
    await user.type(field("Sticker text"), "Road trip");
    await user.click(radio("Typewriter"));
    await user.click(radio("Blue"));
    const text = screen.getAllByText("Road trip", { selector: "text[data-label='sticker']" })[0];
    expect(text).toHaveStyle({ fontFamily: TYPOGRAPHIES.typewriter.fontFamily, color: INKS.blue.hex });
    expect(screen.getByText(/reads: Road trip, in Typewriter typography, Blue ink/)).toBeInTheDocument();
  });

  it("updates the J-Card preview as the user edits", async () => {
    const user = userEvent.setup();
    render(<Editor label="j_card" />);
    expect(screen.getByText("Untitled")).toBeInTheDocument();
    await user.type(field("J-Card title"), "Summer ’94");
    await user.click(radio("Pencil"));
    await user.click(radio("Green"));
    const title = screen.getByText("Summer ’94");
    expect(title).toHaveStyle({ fontFamily: TYPOGRAPHIES.pencil.fontFamily, color: INKS.green.hex });
    expect(screen.queryByText("Untitled")).toBeNull();
  });

  it("enforces the 30 code point cap on the J-Card title while typing", async () => {
    const user = userEvent.setup();
    render(<Editor label="j_card" />);
    await user.type(field("J-Card title"), "a".repeat(60));
    const input = field("J-Card title");
    expect(input.value).toBe("a".repeat(DESIGN_LIMITS.jCardTitle));
    expect(input).toHaveAccessibleDescription("30 / 30 characters");
  });

  it("enforces the 20 code point cap on the sticker text and keeps a typed space", async () => {
    const user = userEvent.setup();
    render(<Editor label="center_sticker" />);
    await user.type(field("Sticker text"), "abc ");
    expect(field("Sticker text").value).toBe("abc ");
    await user.type(field("Sticker text"), "b".repeat(40));
    expect(field("Sticker text").value).toBe("abc " + "b".repeat(DESIGN_LIMITS.stickerText - 4));
    expect(Array.from(field("Sticker text").value)).toHaveLength(DESIGN_LIMITS.stickerText);
  });

  it("counts emoji by code point", async () => {
    const user = userEvent.setup();
    render(<Editor label="center_sticker" />);
    await user.type(field("Sticker text"), "😀😀😀");
    expect(field("Sticker text")).toHaveAccessibleDescription("3 / 20 characters");
    await user.type(field("Sticker text"), "😀".repeat(30));
    const input = field("Sticker text");
    expect(Array.from(input.value)).toHaveLength(20);
    expect(input.value).toBe("😀".repeat(20));
    expect(input).toHaveAccessibleDescription("20 / 20 characters");
  });

  it("announces politely, and only when the limit is reached", async () => {
    const user = userEvent.setup();
    render(<Editor label="center_sticker" />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(screen.getByText("0 / 20 characters")).not.toHaveAttribute("aria-live");
    await user.type(field("Sticker text"), "a");
    expect(status).toBeEmptyDOMElement();
    await user.type(field("Sticker text"), "a".repeat(18));
    expect(status).toBeEmptyDOMElement();
    await user.type(field("Sticker text"), "a");
    expect(status).toHaveTextContent("Limit of 20 characters reached");
  });

  it("renders hostile text literally, as text only", async () => {
    const user = userEvent.setup();
    const hostile = "<img src=x onerror=alert(1)><script>alert(2)</script>";
    const { container } = render(<Editor label="j_card" />);
    await user.type(field("J-Card title"), hostile.slice(0, DESIGN_LIMITS.jCardTitle));
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByText(hostile.slice(0, DESIGN_LIMITS.jCardTitle))).toBeInTheDocument();
  });
});

describe("LabelEditor keyboard", () => {
  // user-event emulates what browsers do for radios (one tab stop per group, arrows move and
  // select, Space selects). jsdom does none of this by itself.
  const j = () => within(screen.getByRole("group", { name: "J-Card typography" }));
  const ink = () => within(screen.getByRole("group", { name: "J-Card ink" }));

  it("keeps the radios native and focusable, with no negative tabindex", () => {
    render(<Editor label="j_card" />);
    for (const r of screen.getAllByRole("radio")) {
      expect(r).not.toBeDisabled();
      expect(r.getAttribute("tabindex")).toBeNull();
    }
  });

  it("Tab goes from the text field to one stop per radio group, on the checked radio", async () => {
    const user = userEvent.setup();
    render(<Editor label="j_card" />);
    await user.tab();
    expect(field("J-Card title")).toHaveFocus();
    await user.tab();
    expect(j().getByRole("radio", { name: "Marker" })).toHaveFocus();
    await user.tab();
    expect(ink().getByRole("radio", { name: "Black" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(j().getByRole("radio", { name: "Marker" })).toHaveFocus();
  });

  it("arrow keys move and select the typography, and the preview follows", async () => {
    const user = userEvent.setup();
    render(<Editor label="j_card" />);
    await user.type(field("J-Card title"), "Mix");
    await user.tab();
    await user.keyboard("{ArrowRight}");
    expect(radio("Typewriter")).toHaveFocus();
    expect(radio("Typewriter")).toBeChecked();
    expect(screen.getByText("Mix")).toHaveStyle({ fontFamily: TYPOGRAPHIES.typewriter.fontFamily });
    await user.keyboard("{ArrowDown}");
    expect(radio("Pencil")).toBeChecked();
    expect(screen.getByText("Mix")).toHaveStyle({ fontFamily: TYPOGRAPHIES.pencil.fontFamily });
    await user.keyboard("{ArrowRight}");
    expect(radio("Printed")).toBeChecked();
    await user.keyboard("{ArrowRight}");
    expect(radio("Marker")).toBeChecked();
    await user.keyboard("{ArrowLeft}");
    expect(radio("Printed")).toBeChecked();
    await user.keyboard("{ArrowUp}");
    expect(radio("Pencil")).toBeChecked();
    expect(ink().getByRole("radio", { name: "Black" })).toBeChecked();
  });

  it("arrow keys move and select the ink, wrapping at both ends, and the preview follows", async () => {
    const user = userEvent.setup();
    render(<Editor label="j_card" />);
    await user.type(field("J-Card title"), "Mix");
    await user.tab();
    await user.tab();
    expect(radio("Black")).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(radio("Green")).toBeChecked();
    expect(screen.getByText("Mix")).toHaveStyle({ color: INKS.green.hex });
    await user.keyboard("{ArrowRight}");
    expect(radio("Black")).toBeChecked();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(radio("Red")).toBeChecked();
    expect(radio("Red")).toHaveFocus();
    expect(screen.getByText("Mix")).toHaveStyle({ color: INKS.red.hex });
    expect(j().getByRole("radio", { name: "Marker" })).toBeChecked();
  });

  it("Space selects the focused radio", async () => {
    const user = userEvent.setup();
    render(<Editor label="j_card" />);
    // Focus an unchecked radio directly: Space on the checked one changes nothing.
    act(() => radio("Red").focus());
    await user.keyboard(" ");
    expect(radio("Red")).toBeChecked();
    expect(radio("Black")).not.toBeChecked();
    expect(radio("Red")).toHaveFocus();
    act(() => radio("Pencil").focus());
    await user.keyboard("[Space]");
    expect(radio("Pencil")).toBeChecked();
    expect(radio("Marker")).not.toBeChecked();
  });

  it("arrow keys in the text field move the caret and do not change the radios", async () => {
    const user = userEvent.setup();
    render(<Editor label="j_card" />);
    await user.type(field("J-Card title"), "ab");
    await user.keyboard("{ArrowLeft}X");
    expect(field("J-Card title").value).toBe("aXb");
    expect(radio("Marker")).toBeChecked();
  });
});
