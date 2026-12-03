import { fireEvent, render, screen, within } from "@testing-library/react";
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

const type = (name: string, value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });

describe("LabelEditor", () => {
  it("labels the field and links the counter with aria-describedby", () => {
    render(<Editor label="center_sticker" />);
    const input = screen.getByRole("textbox", { name: "Sticker text" });
    expect(input).toHaveAccessibleDescription("0 / 24 characters");
    expect(screen.getByRole("group", { name: "Center sticker" })).toBeInTheDocument();
  });

  it("uses native radios inside fieldsets with legends", () => {
    render(<Editor label="j_card" />);
    for (const name of ["J-Card typography", "J-Card ink"]) {
      expect(screen.getByRole("group", { name }).tagName).toBe("FIELDSET");
    }
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(7);
    for (const radio of radios) expect((radio as HTMLInputElement).type).toBe("radio");
    for (const label of ["Marker", "Typewriter", "Pencil", "Black", "Blue", "Red", "Green"]) {
      expect(screen.getByRole("radio", { name: label })).toBeInTheDocument();
    }
  });

  it("keeps the radios of the two editors apart", () => {
    render(
      <>
        <Editor label="j_card" />
        <Editor label="center_sticker" />
      </>,
    );
    const j = within(screen.getByRole("group", { name: "J-Card typography" }));
    fireEvent.click(j.getByRole("radio", { name: "Pencil" }));
    const s = within(screen.getByRole("group", { name: "Center sticker typography" }));
    expect(j.getByRole("radio", { name: "Pencil" })).toBeChecked();
    expect(s.getByRole("radio", { name: "Marker" })).toBeChecked();
  });

  it("updates the sticker preview as the user edits text, typography and ink", () => {
    render(<Editor label="center_sticker" />);
    type("Sticker text", "Road trip");
    fireEvent.click(screen.getByRole("radio", { name: "Typewriter" }));
    fireEvent.click(screen.getByRole("radio", { name: "Blue" }));
    const text = screen.getAllByText("Road trip", { selector: "span.truncate" })[0];
    expect(text).toHaveStyle({ fontFamily: TYPOGRAPHIES.typewriter.fontFamily, color: INKS.blue.hex });
    expect(screen.getByText(/reads: Road trip, in Typewriter typography, Blue ink/)).toBeInTheDocument();
  });

  it("updates the J-Card preview as the user edits", () => {
    render(<Editor label="j_card" />);
    expect(screen.getByText("Untitled")).toBeInTheDocument();
    type("J-Card title", "Summer ’94");
    fireEvent.click(screen.getByRole("radio", { name: "Pencil" }));
    fireEvent.click(screen.getByRole("radio", { name: "Green" }));
    const title = screen.getByText("Summer ’94");
    expect(title).toHaveStyle({ fontFamily: TYPOGRAPHIES.pencil.fontFamily, color: INKS.green.hex });
    expect(screen.queryByText("Untitled")).toBeNull();
  });

  it("enforces the 40 code point cap on the J-Card title", () => {
    render(<Editor label="j_card" />);
    type("J-Card title", "a".repeat(60));
    const input = screen.getByRole("textbox", { name: "J-Card title" }) as HTMLInputElement;
    expect(input.value).toBe("a".repeat(DESIGN_LIMITS.jCardTitle));
    expect(input).toHaveAccessibleDescription("40 / 40 characters");
  });

  it("enforces the 24 code point cap on the sticker text and keeps a typed space", () => {
    render(<Editor label="center_sticker" />);
    type("Sticker text", "abc ");
    expect((screen.getByRole("textbox", { name: "Sticker text" }) as HTMLInputElement).value).toBe("abc ");
    type("Sticker text", "b".repeat(40));
    expect((screen.getByRole("textbox", { name: "Sticker text" }) as HTMLInputElement).value).toBe(
      "b".repeat(DESIGN_LIMITS.stickerText),
    );
  });

  it("counts emoji by code point", () => {
    render(<Editor label="center_sticker" />);
    type("Sticker text", "😀😀😀");
    expect(screen.getByRole("textbox", { name: "Sticker text" })).toHaveAccessibleDescription(
      "3 / 24 characters",
    );
    type("Sticker text", "😀".repeat(30));
    const input = screen.getByRole("textbox", { name: "Sticker text" }) as HTMLInputElement;
    expect(Array.from(input.value)).toHaveLength(24);
    expect(input).toHaveAccessibleDescription("24 / 24 characters");
  });

  it("announces politely, and only when the limit is reached", () => {
    render(<Editor label="center_sticker" />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(screen.getByText("0 / 24 characters")).not.toHaveAttribute("aria-live");
    type("Sticker text", "a");
    expect(status).toBeEmptyDOMElement();
    type("Sticker text", "a".repeat(23));
    expect(status).toBeEmptyDOMElement();
    type("Sticker text", "a".repeat(24));
    expect(status).toHaveTextContent("Limit of 24 characters reached");
  });

  it("renders hostile text literally, as text only", () => {
    const hostile = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const { container } = render(<Editor label="j_card" />);
    type("J-Card title", hostile.slice(0, 40));
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByText(hostile.slice(0, 40))).toBeInTheDocument();
  });

  it("selects typography and ink with radios that are focusable and native", () => {
    render(<Editor label="j_card" />);
    for (const radio of screen.getAllByRole("radio")) {
      expect(radio).not.toBeDisabled();
      expect(radio.getAttribute("tabindex")).toBeNull();
    }
    const red = screen.getByRole("radio", { name: "Red" });
    red.focus();
    expect(red).toHaveFocus();
    // A browser turns Space on a focused radio into a click. jsdom does not.
    fireEvent.click(red);
    expect(red).toBeChecked();
    expect(screen.getByRole("radio", { name: "Black" })).not.toBeChecked();
  });
});
