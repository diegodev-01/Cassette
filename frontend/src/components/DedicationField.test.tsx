import { fireEvent, render, screen } from "@testing-library/react";
import { useReducer } from "react";
import { describe, expect, it } from "vitest";
import { DEFAULT_TAPE_DESIGN } from "../domain/design";
import { designReducer } from "../state/designReducer";
import { DedicationField } from "./DedicationField";

function Harness() {
  const [design, dispatch] = useReducer(designReducer, DEFAULT_TAPE_DESIGN);
  return (
    <DedicationField
      dedication={design.dedication}
      onChange={(text) => dispatch({ type: "setDedication", text })}
    />
  );
}

const field = () => screen.getByRole("textbox", { name: "Dedication" }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const preview = () => screen.getByTestId("dedication-text");

describe("DedicationField", () => {
  it("labels the textarea and links the counter with aria-describedby", () => {
    render(<Harness />);
    expect(field().tagName).toBe("TEXTAREA");
    expect(field()).toHaveAccessibleDescription("0 / 140 characters, 0 / 4 lines");
    expect(screen.getByText("No dedication")).toBeInTheDocument();
  });

  it("shows the typed text in the back case preview", () => {
    render(<Harness />);
    type("For Ana, with love");
    expect(preview()).toHaveTextContent("For Ana, with love");
    expect(screen.queryByText("No dedication")).toBeNull();
    expect(field()).toHaveAccessibleDescription("18 / 140 characters, 1 / 4 lines");
  });

  it("caps the dedication at 140 code points, counting emoji as one", () => {
    render(<Harness />);
    type("😀".repeat(200));
    expect(Array.from(field().value)).toHaveLength(140);
    expect(field()).toHaveAccessibleDescription("140 / 140 characters, 1 / 4 lines");
    type("a".repeat(500));
    expect(field().value).toBe("a".repeat(140));
  });

  it("caps the dedication at 4 lines", () => {
    render(<Harness />);
    type("1\n2\n3\n4\n5\n6");
    expect(field().value).toBe("1\n2\n3\n4");
    expect(field()).toHaveAccessibleDescription("7 / 140 characters, 4 / 4 lines");
  });

  it("keeps line breaks in the preview as text, with pre-line white space", () => {
    render(<Harness />);
    type("Dear Ana,\nlove always\n— D");
    expect(preview().textContent).toBe("Dear Ana,\nlove always\n— D");
    expect(preview().tagName).toBe("P");
    expect(preview()).toHaveClass("whitespace-pre-line");
    expect(preview().querySelector("br")).toBeNull();
  });

  it("converts CRLF pasted into the field to LF", () => {
    render(<Harness />);
    type("a\r\nb");
    expect(preview().textContent).toBe("a\nb");
  });

  it("renders hostile text literally", () => {
    const hostile = '<img src=x onerror=alert(1)>\n<script>alert(2)</script>\n"><b>x</b>';
    const { container } = render(<Harness />);
    type(hostile);
    expect(preview().textContent).toBe(hostile);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(preview().children).toHaveLength(0);
  });

  it("announces politely, and only when a limit is reached", () => {
    render(<Harness />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(screen.getByText(/0 \/ 140 characters/)).not.toHaveAttribute("aria-live");
    type("hello");
    expect(status).toBeEmptyDOMElement();
    type("1\n2\n3\n4");
    expect(status).toHaveTextContent("Limit of 4 lines reached");
    type("a".repeat(140));
    expect(status).toHaveTextContent("Limit of 140 characters reached");
  });
});
