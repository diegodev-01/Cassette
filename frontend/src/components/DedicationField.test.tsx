import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
const preview = () => screen.getByTestId("dedication-text");

describe("DedicationField", () => {
  it("labels the textarea and links the counter with aria-describedby", () => {
    render(<Harness />);
    expect(field().tagName).toBe("TEXTAREA");
    expect(field()).toHaveAccessibleDescription("0 / 140 characters, 0 / 4 lines");
    expect(screen.getByText("No dedication")).toBeInTheDocument();
  });

  it("is reachable with Tab and takes typed text", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.tab();
    expect(field()).toHaveFocus();
    await user.keyboard("For Ana, with love");
    expect(field().value).toBe("For Ana, with love");
  });

  it("shows the typed text in the back case preview", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(field(), "For Ana, with love");
    expect(preview()).toHaveTextContent("For Ana, with love");
    expect(screen.queryByText("No dedication")).toBeNull();
    expect(field()).toHaveAccessibleDescription("18 / 140 characters, 1 / 4 lines");
  });

  it("caps the dedication at 140 code points while typing, counting emoji as one", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(field(), "😀".repeat(145));
    expect(Array.from(field().value)).toHaveLength(140);
    expect(field().value).toBe("😀".repeat(140));
    expect(field()).toHaveAccessibleDescription("140 / 140 characters, 1 / 4 lines");
    await user.keyboard("a");
    expect(field().value).toBe("😀".repeat(140));
  });

  it("caps plain text at 140 characters while typing", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(field(), "a".repeat(150));
    expect(field().value).toBe("a".repeat(140));
  });

  it("Enter adds a new line, one per press", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(field(), "Dear Ana,");
    await user.keyboard("{Enter}");
    expect(field().value).toBe("Dear Ana,\n");
    expect(field()).toHaveAccessibleDescription("10 / 140 characters, 2 / 4 lines");
    await user.keyboard("love always");
    expect(preview().textContent).toBe("Dear Ana,\nlove always");
  });

  it("Enter stops adding lines at the 4-line cap", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(field(), "1{Enter}2{Enter}3{Enter}4");
    expect(field().value).toBe("1\n2\n3\n4");
    expect(field()).toHaveAccessibleDescription("7 / 140 characters, 4 / 4 lines");
    await user.keyboard("{Enter}{Enter}");
    expect(field().value).toBe("1\n2\n3\n4");
    expect(field()).toHaveAccessibleDescription("7 / 140 characters, 4 / 4 lines");
  });

  it("keeps line breaks in the preview as text, with pre-line white space", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(field(), "Dear Ana,{Enter}love always{Enter}— D");
    expect(preview().textContent).toBe("Dear Ana,\nlove always\n— D");
    expect(preview().tagName).toBe("P");
    expect(preview()).toHaveClass("whitespace-pre-line");
    expect(preview().querySelector("br")).toBeNull();
  });

  it("converts CRLF pasted into the field to LF", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(field());
    await user.paste("a\r\nb");
    expect(preview().textContent).toBe("a\nb");
  });

  it("caps pasted text at 4 lines", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(field());
    await user.paste("1\n2\n3\n4\n5\n6");
    expect(field().value).toBe("1\n2\n3\n4");
  });

  it("renders hostile text literally", async () => {
    const user = userEvent.setup();
    const hostile = '<img src=x onerror=alert(1)>\n<script>alert(2)</script>\n"><b>x</b>';
    const { container } = render(<Harness />);
    await user.click(field());
    await user.paste(hostile);
    expect(preview().textContent).toBe(hostile);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(preview().children).toHaveLength(0);
  });

  it("announces politely, and only when a limit is reached", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(screen.getByText(/0 \/ 140 characters/)).not.toHaveAttribute("aria-live");
    await user.type(field(), "hello");
    expect(status).toBeEmptyDOMElement();
    await user.clear(field());
    await user.type(field(), "1{Enter}2{Enter}3{Enter}4");
    expect(status).toHaveTextContent("Limit of 4 lines reached");
    await user.clear(field());
    await user.type(field(), "a".repeat(140));
    expect(status).toHaveTextContent("Limit of 140 characters reached");
  });
});
