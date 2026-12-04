import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QRCodeSVG } from "qrcode.react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QR_DOWNLOAD_NAME, QR_LABEL, ShareQr } from "./ShareQr";

const URL_A = "https://mixtape.test/#s=NoIgDgpgJgBAbgSwHYBdoHsDmAnAhgZxwEYBmAWgBoBWXEgGwE5CAmAdgGZNEBjAWwBdswAHQBzAK4AHCDADMAThpA";
const URL_B = "https://mixtape.test/#s=BwEwDgjgBAbgDAWgGzlQJgIYBMJwEYBmeSAVgHwOCBaIAdgHZA";

const pathOf = (svg: Element) => Array.from(svg.querySelectorAll("path")).map((p) => p.getAttribute("d"));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ShareQr", () => {
  it("renders an SVG with an accessible name", () => {
    render(<ShareQr url={URL_A} />);
    const qr = screen.getByRole("img", { name: "QR code for this tape's share link" });
    expect(QR_LABEL).toBe("QR code for this tape's share link");
    expect(qr.tagName.toLowerCase()).toBe("svg");
    expect(pathOf(qr).join("")).not.toBe("");
  });

  it("draws a different code for a different URL", () => {
    const { rerender } = render(<ShareQr url={URL_A} />);
    const before = pathOf(screen.getByRole("img", { name: QR_LABEL }));

    rerender(<ShareQr url={URL_B} />);

    const after = pathOf(screen.getByRole("img", { name: QR_LABEL }));
    expect(after).not.toEqual(before);
  });

  it("draws the same code for the same URL", () => {
    const { rerender } = render(<ShareQr url={URL_A} />);
    const before = pathOf(screen.getByRole("img", { name: QR_LABEL }));
    rerender(<ShareQr url={URL_A} />);
    expect(pathOf(screen.getByRole("img", { name: QR_LABEL }))).toEqual(before);
  });

  it("is a square with a white quiet zone, so it scans on the dark page", () => {
    render(<ShareQr url={URL_A} />);
    const qr = screen.getByRole("img", { name: QR_LABEL });
    expect(qr.getAttribute("width")).toBe(qr.getAttribute("height"));
    const [background] = Array.from(qr.querySelectorAll("path"));
    expect(background.getAttribute("fill")).toBe("#ffffff");
  });

  it("uses error correction level M, with no automatic boost", () => {
    const shapeAt = (level: "L" | "M" | "Q" | "H") => {
      const { container, unmount } = render(
        <QRCodeSVG value={URL_A} size={288} level={level} boostLevel={false} marginSize={4} />,
      );
      const shape = pathOf(container.querySelector("svg") as Element).join("|");
      unmount();
      return shape;
    };
    const { container } = render(<ShareQr url={URL_A} />);
    const actual = pathOf(container.querySelector("svg") as Element).join("|");

    expect(actual).toBe(shapeAt("M"));
    expect(actual).not.toBe(shapeAt("L"));
    expect(actual).not.toBe(shapeAt("Q"));
    expect(actual).not.toBe(shapeAt("H"));
  });

  it("downloads a standalone SVG file", async () => {
    const created: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      created.push(blob as Blob);
      return "blob:qr";
    });
    URL.revokeObjectURL = vi.fn();
    const downloads: { name: string; href: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ name: this.download, href: this.href });
    });
    const user = userEvent.setup();
    render(<ShareQr url={URL_A} />);

    await user.click(screen.getByRole("button", { name: "Download QR (SVG)" }));

    expect(QR_DOWNLOAD_NAME).toBe("cassette-qr.svg");
    expect(downloads).toEqual([{ name: "cassette-qr.svg", href: "blob:qr" }]);
    expect(created[0].type).toBe("image/svg+xml;charset=utf-8");
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(created[0]);
    });
    expect(text.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<svg')).toBe(true);
    expect(text).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(text).toContain("</svg>");
    expect(text).not.toContain("<script");
  });
});
