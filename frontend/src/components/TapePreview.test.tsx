import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeDesign } from "../test/fixtures";
import { INKS, PAPERS } from "../themes/ink";
import { TYPOGRAPHIES } from "../themes/typography";
import { TapePreview } from "./TapePreview";

describe("TapePreview", () => {
  it("hides the drawing from assistive tech and gives a text summary", () => {
    const { container } = render(<TapePreview design={makeDesign({ shell: "gold" })} />);
    expect(container.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
    expect(screen.getByText(/Cassette preview, Gold Edition shell/)).toBeInTheDocument();
    expect(screen.getByText(/center sticker is blank/i)).toBeInTheDocument();
  });

  it("shows the sticker text in its typography and ink", () => {
    render(
      <TapePreview
        design={makeDesign({
          center_sticker: { text: "Side A", typography: "typewriter", ink: "red" },
        })}
      />,
    );
    const text = screen.getByText("Side A");
    expect(text).toHaveStyle({ fontFamily: TYPOGRAPHIES.typewriter.fontFamily, color: INKS.red.hex });
    expect(text.parentElement).toHaveStyle({ backgroundColor: PAPERS.sticker });
    expect(screen.getByText(/reads: Side A, in Typewriter typography, Red ink/)).toBeInTheDocument();
  });

  it("renders hostile sticker text literally, never as markup or style", () => {
    const hostile = '<img src=x onerror=alert(1)><b>x</b>"; color: red';
    const { container } = render(
      <TapePreview
        design={makeDesign({
          center_sticker: { text: hostile, typography: "marker", ink: "black" },
        })}
      />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(screen.getAllByText(hostile, { exact: false }).length).toBeGreaterThan(0);
    const span = container.querySelector("span.truncate")!;
    expect(span.textContent).toBe(hostile);
    expect(span.getAttribute("style")).not.toContain("onerror");
    expect(span.className).not.toContain("onerror");
  });
});
