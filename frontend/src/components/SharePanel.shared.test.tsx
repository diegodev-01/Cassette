import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShareMethod } from "../api/telemetry";
import { DEFAULT_TAPE_DESIGN } from "../domain/design";
import type { ShareableTape } from "../share/payload";
import { QR_PNG_FAILED_MESSAGE } from "./ShareQr";
import { SharePanel } from "./SharePanel";

const BASE = "https://mixtape.test/app/";

const tape = (): ShareableTape => ({
  format: "C-60",
  side_a: [{ track_id: "dz_1" }, { track_id: "it_2" }],
  side_b: [],
  design: DEFAULT_TAPE_DESIGN,
});

function renderPanel() {
  const onShared = vi.fn<(method: ShareMethod) => void>();
  render(<SharePanel tape={tape()} baseUrl={BASE} onShared={onShared} />);
  return onShared;
}

/** The user-event clipboard is replaced after `setup()`, so a test that needs its own does it after. */
function stubClipboard(writeText: () => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

function stubDownloads() {
  URL.createObjectURL = vi.fn(() => "blob:file");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
}

function stubCanvas({ png = true }: { png?: boolean } = {}) {
  vi.stubGlobal(
    "Image",
    class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
    imageSmoothingEnabled: true,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (callback: BlobCallback) {
    callback(png ? new Blob(["png"], { type: "image/png" }) : null);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(navigator, "share");
});

describe("SharePanel: onShared", () => {
  it("reports nothing until something is shared", () => {
    const onShared = renderPanel();
    expect(onShared).not.toHaveBeenCalled();
  });

  it("reports copy_modal once after a copy, and not after a failed one", async () => {
    const user = userEvent.setup();
    const onShared = renderPanel();
    Object.defineProperty(document, "execCommand", { value: vi.fn(() => false), configurable: true });

    stubClipboard(() => Promise.reject(new Error("denied")));
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(await screen.findByText(/couldn't copy/i)).toBeInTheDocument();
    expect(onShared).not.toHaveBeenCalled();

    stubClipboard(() => Promise.resolve());
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() => expect(onShared).toHaveBeenCalledTimes(1));
    expect(onShared).toHaveBeenCalledWith("copy_modal");
    Reflect.deleteProperty(document, "execCommand");
  });

  it("reports qr_svg once after the SVG is offered", async () => {
    stubDownloads();
    const user = userEvent.setup();
    const onShared = renderPanel();

    await user.click(screen.getByRole("button", { name: "Download QR (SVG)" }));

    expect(onShared.mock.calls).toEqual([["qr_svg"]]);
  });

  it("reports qr_png once, after the PNG was made and offered", async () => {
    stubDownloads();
    stubCanvas();
    const user = userEvent.setup();
    const onShared = renderPanel();

    await user.click(screen.getByRole("button", { name: "Download QR (PNG)" }));

    await waitFor(() => expect(onShared).toHaveBeenCalledTimes(1));
    expect(onShared).toHaveBeenCalledWith("qr_png");
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
  });

  it("reports no qr_png when the PNG cannot be made", async () => {
    stubDownloads();
    stubCanvas({ png: false });
    const user = userEvent.setup();
    const onShared = renderPanel();

    await user.click(screen.getByRole("button", { name: "Download QR (PNG)" }));

    expect(await screen.findByText(QR_PNG_FAILED_MESSAGE)).toBeInTheDocument();
    expect(onShared).not.toHaveBeenCalled();
  });

  it.each([
    ["Email", "email"],
    ["WhatsApp", "whatsapp"],
    ["Telegram", "telegram"],
    ["X", "x"],
  ])("reports %s on the click of its link", async (name, method) => {
    const user = userEvent.setup();
    const onShared = renderPanel();
    const link = within(screen.getByRole("list", { name: "Send through another app" })).getByRole("link", { name });
    // The link opens another app or tab: stop jsdom from following it.
    link.addEventListener("click", (event) => event.preventDefault());

    await user.click(link);

    expect(onShared.mock.calls).toEqual([[method]]);
  });

  describe("native share", () => {
    const stubShare = (impl: () => Promise<void>) => {
      Object.defineProperty(navigator, "share", { value: vi.fn(impl), configurable: true });
    };

    it("reports native_share after the share sheet finishes", async () => {
      stubShare(() => Promise.resolve());
      const user = userEvent.setup();
      const onShared = renderPanel();

      await user.click(screen.getByRole("button", { name: "Share…" }));

      await waitFor(() => expect(onShared).toHaveBeenCalledTimes(1));
      expect(onShared).toHaveBeenCalledWith("native_share");
    });

    it("reports nothing when the user closes the share sheet (AbortError)", async () => {
      stubShare(() => Promise.reject(new DOMException("closed", "AbortError")));
      const user = userEvent.setup();
      const onShared = renderPanel();

      await user.click(screen.getByRole("button", { name: "Share…" }));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(onShared).not.toHaveBeenCalled();
    });

    it("reports nothing when the share fails for another reason", async () => {
      stubShare(() => Promise.reject(new Error("no")));
      const user = userEvent.setup();
      const onShared = renderPanel();

      await user.click(screen.getByRole("button", { name: "Share…" }));

      expect(await screen.findByRole("status")).toBeInTheDocument();
      expect(onShared).not.toHaveBeenCalled();
    });
  });

  describe("NFC", () => {
    const installNfc = (write: () => Promise<void>) => {
      class MockNDEFReader {
        write = vi.fn(write);
      }
      vi.stubGlobal("NDEFReader", MockNDEFReader);
      vi.stubGlobal("isSecureContext", true);
    };

    it("reports nfc once when the tag was written", async () => {
      installNfc(() => Promise.resolve());
      const user = userEvent.setup();
      const onShared = renderPanel();

      await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));

      await waitFor(() => expect(onShared).toHaveBeenCalledTimes(1));
      expect(onShared).toHaveBeenCalledWith("nfc");
    });

    it("reports nothing when the write fails or is cancelled", async () => {
      installNfc(() => Promise.reject(new DOMException("no tag", "NotSupportedError")));
      const user = userEvent.setup();
      const onShared = renderPanel();

      await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "Write to NFC tag" })).toBeEnabled());
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(onShared).not.toHaveBeenCalled();
    });
  });

  it("works without a listener", async () => {
    stubDownloads();
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    await user.click(screen.getByRole("button", { name: "Download QR (SVG)" }));
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
  });
});
