import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TAPE_DESIGN } from "../domain/design";
import { MAX_SHARE_URL_LENGTH, decodeSharePayload, type ShareableTape } from "../share/payload";
import { QUICK_LINKS_PRIVACY_NOTE } from "../lib/shareText";
import { QR_PNG_FAILED_MESSAGE } from "./ShareQr";
import { COPIED_RESET_MS, COPY_FAILED_MESSAGE, CONTACT_WARNING, SharePanel } from "./SharePanel";
import { OVERAGE_HINTS } from "../share/shareMessages";
import { NATIVE_SHARE_FAILED_MESSAGE } from "./share/ShareSend";

const BASE = "https://mixtape.test/app/";

const tape = (overrides: Partial<ShareableTape> = {}): ShareableTape => ({
  format: "C-60",
  side_a: [{ track_id: "dz_1" }, { track_id: "it_2" }],
  side_b: [],
  design: DEFAULT_TAPE_DESIGN,
  ...overrides,
});

/** Ids that look random (10 digits each), so they do not compress well. */
const manyTracks = (count: number): ShareableTape["side_a"] => {
  let state = 12345;
  const digit = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 16) % 10;
  };
  return Array.from({ length: count }, () => ({
    track_id: `dz_${1 + (digit() % 9)}${Array.from({ length: 9 }, digit).join("")}`,
  }));
};

const linkValue = () => (screen.getByLabelText("Share link") as HTMLInputElement).value;
const decoded = () => decodeSharePayload(linkValue().slice(linkValue().indexOf("#")));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SharePanel", () => {
  it("shows the share link, with its length and the limit", () => {
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    const url = linkValue();
    expect(url.startsWith(`${BASE}#s=`)).toBe(true);
    expect(screen.getByText(`${url.length} of ${MAX_SHARE_URL_LENGTH} characters`)).toBeInTheDocument();
    expect(decoded()).toMatchObject({ v: 1, format: "C-60", a: ["dz_1", "it_2"] });
  });

  it("uses this page's address by default", () => {
    render(<SharePanel tape={tape()} />);
    expect(linkValue().startsWith(`${window.location.origin}${window.location.pathname}#s=`)).toBe(true);
  });

  it("asks for a track first when there is nothing to share", () => {
    render(<SharePanel tape={null} baseUrl={BASE} />);
    expect(screen.getByText("Add a track to Side A to share the tape.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Share link")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy link" })).not.toBeInTheDocument();
  });

  it("warns that anyone with the link or code can read the contact info", () => {
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    expect(CONTACT_WARNING).toBe("Anyone who scans this code or opens the link can read this contact info.");
    expect(screen.getByText(CONTACT_WARNING)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveAccessibleDescription(
      expect.stringContaining(CONTACT_WARNING),
    );
  });

  it("adds the contact to the link as it is typed, and removes it when cleared", async () => {
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    const withoutContact = linkValue();
    expect(decoded()?.c).toBeUndefined();

    await user.type(screen.getByRole("textbox", { name: "Name" }), "Ana López");
    await user.type(screen.getByRole("textbox", { name: "Email" }), "ana@example.com");
    await user.type(screen.getByRole("textbox", { name: "Phone" }), "+34 600 123 456");

    expect(decoded()?.c).toEqual({ fn: "Ana López", email: "ana@example.com", tel: "+34 600 123 456" });
    expect(linkValue().length).toBeGreaterThan(withoutContact.length);

    await user.clear(screen.getByRole("textbox", { name: "Name" }));
    await user.clear(screen.getByRole("textbox", { name: "Email" }));
    await user.clear(screen.getByRole("textbox", { name: "Phone" }));
    expect(linkValue()).toBe(withoutContact);
  });

  it("explains a missing name and gives no link until it is fixed", async () => {
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);

    await user.type(screen.getByRole("textbox", { name: "Email" }), "ana@example.com");

    expect(screen.getByRole("alert")).toHaveTextContent("Add a name to share contact info.");
    expect(screen.getByRole("textbox", { name: "Name" })).toBeInvalid();
    expect(screen.queryByLabelText("Share link")).not.toBeInTheDocument();
    expect(screen.getByText("Fix the contact info to get a link.")).toBeInTheDocument();

    await user.type(screen.getByRole("textbox", { name: "Name" }), "Ana");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Share link")).toBeInTheDocument();
  });

  it("explains an invalid email and phone", async () => {
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Ana");

    await user.type(screen.getByRole("textbox", { name: "Email" }), "nope");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a valid email address.");
    expect(screen.getByRole("textbox", { name: "Email" })).toBeInvalid();
    await user.clear(screen.getByRole("textbox", { name: "Email" }));

    await user.type(screen.getByRole("textbox", { name: "Phone" }), "call me");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a valid phone number.");
  });

  it("refuses a tape that is too big, says what to remove, and never shows a truncated link", () => {
    render(<SharePanel tape={tape({ side_a: manyTracks(100) })} baseUrl={BASE} />);

    const message = screen.getByText(/too big to share as a link/);
    expect(message).toHaveTextContent(/of 1000 characters/);
    expect(message).toHaveTextContent(/Remove some tracks/);
    expect(message).not.toHaveTextContent(/contact/);
    expect(screen.queryByLabelText("Share link")).not.toBeInTheDocument();
    // The action stays in view, disabled, and says why.
    expect(screen.getByRole("button", { name: "Copy link" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Copy link" })).toHaveAccessibleDescription(
      expect.stringContaining("too big to share as a link"),
    );
  });

  it("names the contact as something to drop when one is present", async () => {
    const user = userEvent.setup();
    // A tape that fits alone and does not fit with a maximum contact.
    render(<SharePanel tape={tape({ side_a: manyTracks(60) })} baseUrl={BASE} />);
    expect(screen.getByLabelText("Share link")).toBeInTheDocument();

    await user.type(screen.getByRole("textbox", { name: "Name" }), "Ana María de los Ángeles Fernández");
    await user.type(screen.getByRole("textbox", { name: "Email" }), "ana.maria.fernandez.de.los.angeles@correo-ejemplo.example.com");
    await user.type(screen.getByRole("textbox", { name: "Phone" }), "+34 600 123 456 789 000 111");

    const message = await screen.findByText(/too big to share as a link/);
    expect(message).toHaveTextContent(/Remove the contact info or some tracks/);
    expect(screen.queryByLabelText("Share link")).not.toBeInTheDocument();

    await user.clear(screen.getByRole("textbox", { name: "Name" }));
    await user.clear(screen.getByRole("textbox", { name: "Email" }));
    await user.clear(screen.getByRole("textbox", { name: "Phone" }));
    expect(screen.getByLabelText("Share link")).toBeInTheDocument();
  });
});

describe("SharePanel: Copy link", () => {
  it("copies with the Clipboard API", async () => {
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);

    await user.click(screen.getByRole("button", { name: "Copy link" }));

    expect(await navigator.clipboard.readText()).toBe(linkValue());
    expect(screen.getByRole("status")).toHaveTextContent("Copied!");
  });

  it("falls back to selecting the link and execCommand when the Clipboard API is missing", async () => {
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    const exec = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: exec, configurable: true });

    await user.click(screen.getByRole("button", { name: "Copy link" }));

    expect(exec).toHaveBeenCalledWith("copy");
    expect(screen.getByLabelText("Share link")).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("Copied!");
    Reflect.deleteProperty(document, "execCommand");
  });

  it("falls back when the Clipboard API rejects", async () => {
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockRejectedValue(new DOMException("denied", "NotAllowedError")) },
      configurable: true,
    });
    const exec = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: exec, configurable: true });

    await user.click(screen.getByRole("button", { name: "Copy link" }));

    expect(exec).toHaveBeenCalledWith("copy");
    expect(screen.getByRole("status")).toHaveTextContent("Copied!");
    Reflect.deleteProperty(document, "execCommand");
  });

  it("tells the user to copy by hand when nothing works", async () => {
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    Object.defineProperty(document, "execCommand", { value: vi.fn(() => false), configurable: true });

    await user.click(screen.getByRole("button", { name: "Copy link" }));

    expect(screen.getByRole("status")).toHaveTextContent("Couldn't copy automatically. Select the link and copy it.");
    Reflect.deleteProperty(document, "execCommand");
  });

  it("clears the copied message when the link changes", async () => {
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(screen.getByRole("status")).toBeInTheDocument();

    await user.type(screen.getByRole("textbox", { name: "Name" }), "A");
    expect(within(screen.getByRole("region", { name: "Share" })).queryByRole("status")).not.toBeInTheDocument();
  });
});

describe("SharePanel: QR code", () => {
  const qr = () => screen.queryByRole("img", { name: "QR code for this tape's share link" });
  const qrShape = () => Array.from(qr()?.querySelectorAll("path") ?? []).map((p) => p.getAttribute("d")).join("|");

  it("shows the QR code, with a download action, when the link was made", () => {
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    expect(qr()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download QR (SVG)" })).toBeEnabled();
  });

  it("shows no QR code when the tape is too big, only the reason", () => {
    render(<SharePanel tape={tape({ side_a: manyTracks(100) })} baseUrl={BASE} />);
    expect(screen.getByText(/too big to share as a link/)).toBeInTheDocument();
    expect(qr()).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download QR (SVG)" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Download QR (PNG)" })).toBeDisabled();
  });

  it("shows no QR code without a tape, or with an invalid contact", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<SharePanel tape={null} baseUrl={BASE} />);
    expect(qr()).not.toBeInTheDocument();

    rerender(<SharePanel tape={tape()} baseUrl={BASE} />);
    expect(qr()).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Email" }), "ana@example.com");
    expect(qr()).not.toBeInTheDocument();
  });

  it("draws a new code when the link changes, and the old one when it changes back", async () => {
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    const plain = qrShape();
    expect(plain).not.toBe("");

    await user.type(screen.getByRole("textbox", { name: "Name" }), "Ana");
    const withContact = qrShape();
    expect(withContact).not.toBe(plain);

    await user.clear(screen.getByRole("textbox", { name: "Name" }));
    expect(qrShape()).toBe(plain);
  });

  it("draws a new code when the tape changes", () => {
    const { rerender } = render(<SharePanel tape={tape()} baseUrl={BASE} />);
    const before = qrShape();
    rerender(<SharePanel tape={tape({ side_a: [{ track_id: "dz_1" }, { track_id: "it_9999" }] })} baseUrl={BASE} />);
    expect(qrShape()).not.toBe(before);
  });

  it("goes away when the tape grows too big, and comes back when it fits again", () => {
    const { rerender } = render(<SharePanel tape={tape()} baseUrl={BASE} />);
    expect(qr()).toBeInTheDocument();
    rerender(<SharePanel tape={tape({ side_a: manyTracks(100) })} baseUrl={BASE} />);
    expect(qr()).not.toBeInTheDocument();
    rerender(<SharePanel tape={tape()} baseUrl={BASE} />);
    expect(qr()).toBeInTheDocument();
  });
});

describe("SharePanel: NFC", () => {
  const nfcButton = () => screen.queryByRole("button", { name: "Write to NFC tag" });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows nothing about NFC where Web NFC is not supported", () => {
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    expect(nfcButton()).not.toBeInTheDocument();
  });

  it("offers the write for the share link where Web NFC is supported", async () => {
    const writes: { message: NDEFMessageInit; options?: NDEFWriteOptions }[] = [];
    vi.stubGlobal(
      "NDEFReader",
      class {
        write(message: NDEFMessageInit, options?: NDEFWriteOptions) {
          writes.push({ message, options });
          return Promise.resolve();
        }
      },
    );
    vi.stubGlobal("isSecureContext", true);
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);

    await user.click(nfcButton() as HTMLElement);

    expect(writes).toHaveLength(1);
    expect(writes[0].message).toEqual({ records: [{ recordType: "url", data: linkValue() }] });
    expect(await screen.findByText("Tape written to the tag.")).toBeInTheDocument();
  });

  it("does not offer the write when the tape is too big to share", () => {
    vi.stubGlobal("NDEFReader", class {});
    vi.stubGlobal("isSecureContext", true);
    render(<SharePanel tape={tape({ side_a: manyTracks(100) })} baseUrl={BASE} />);
    expect(nfcButton()).not.toBeInTheDocument();
  });
});

describe("SharePanel: card", () => {
  const withDesign = (overrides: Partial<ShareableTape["design"]> = {}): ShareableTape["design"] => ({
    ...DEFAULT_TAPE_DESIGN,
    ...overrides,
  });

  it("shows a mini cassette in the current shell, with the title, format and counts", () => {
    const design = withDesign({
      shell: "neon",
      j_card: { ...DEFAULT_TAPE_DESIGN.j_card, title: "Road trip" },
    });
    render(
      <SharePanel
        tape={tape({ format: "C-90", design, side_b: [{ track_id: "dz_8", explainability_note: "", origin: "catalog" }] })}
        baseUrl={BASE}
      />,
    );
    const card = screen.getByRole("figure", { name: "Tape card" });
    expect(within(card).getByText("Road trip")).toBeInTheDocument();
    expect(within(card).getByText(/C-90 · Side A: 2 tracks · Side B: 1 track$/)).toBeInTheDocument();
    expect(card.querySelector("[data-shell='neon']")).not.toBeNull();
  });

  it("says 'Untitled tape' and 'No Side B' when the tape has neither", () => {
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    const card = within(screen.getByRole("figure", { name: "Tape card" }));
    expect(card.getByText("Untitled tape")).toBeInTheDocument();
    expect(card.getByText(/Side A: 2 tracks · No Side B/)).toBeInTheDocument();
    expect(card.queryByTestId("card-dedication")).not.toBeInTheDocument();
  });

  it("shows only the start of a long dedication, on one line", () => {
    const dedication = `For Ana\n${"x".repeat(200)}`;
    render(<SharePanel tape={tape({ design: withDesign({ dedication }) })} baseUrl={BASE} />);
    const text = screen.getByTestId("card-dedication").textContent ?? "";
    expect(text.startsWith("“For Ana xxx")).toBe(true);
    expect(text.endsWith("…”")).toBe(true);
    expect(text).not.toContain("\n");
    expect(text.length).toBeLessThan(90);
  });

  it("renders what the user wrote as text, not markup", () => {
    const design = withDesign({
      j_card: { ...DEFAULT_TAPE_DESIGN.j_card, title: "<img src=x onerror=alert(1)>" },
    });
    const { container } = render(<SharePanel tape={tape({ design })} baseUrl={BASE} />);
    expect(screen.getAllByText("<img src=x onerror=alert(1)>").length).toBeGreaterThan(0);
    expect(container.querySelector("img[src='x']")).toBeNull();
  });

  it("has no card without a tape", () => {
    render(<SharePanel tape={null} baseUrl={BASE} />);
    expect(screen.queryByRole("figure", { name: "Tape card" })).not.toBeInTheDocument();
  });
});

describe("SharePanel: Copied! feedback", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows 'Copied!' next to the button, then removes it after 2 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<SharePanel tape={tape()} baseUrl={BASE} />);

    await user.click(screen.getByRole("button", { name: "Copy link" }));
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Copied!");
    // role="status" is a polite live region.
    expect(status).toHaveAttribute("role", "status");

    act(() => void vi.advanceTimersByTime(COPIED_RESET_MS - 100));
    expect(screen.getByRole("status")).toHaveTextContent("Copied!");
    act(() => void vi.advanceTimersByTime(200));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("restarts the 2 seconds when the link is copied again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<SharePanel tape={tape()} baseUrl={BASE} />);

    await user.click(screen.getByRole("button", { name: "Copy link" }));
    act(() => void vi.advanceTimersByTime(1500));
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    act(() => void vi.advanceTimersByTime(1500));
    expect(screen.getByRole("status")).toHaveTextContent("Copied!");
    act(() => void vi.advanceTimersByTime(600));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("does not time out the message that tells the user to copy by hand", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    Object.defineProperty(document, "execCommand", { value: vi.fn(() => false), configurable: true });

    await user.click(screen.getByRole("button", { name: "Copy link" }));
    act(() => void vi.advanceTimersByTime(5000));

    expect(screen.getByRole("status")).toHaveTextContent(COPY_FAILED_MESSAGE);
    Reflect.deleteProperty(document, "execCommand");
  });
});

/** jsdom's Blob has no `text()`. */
function readText(blob: Blob): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
}

/** Records the files the page offers for download. */
function captureDownloads() {
  const created: Blob[] = [];
  const downloads: { name: string; href: string }[] = [];
  URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
    created.push(blob as Blob);
    return `blob:file-${created.length}`;
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ name: this.download, href: this.href });
  });
  return { created, downloads };
}

describe("SharePanel: QR downloads", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("downloads the QR code as an SVG file", async () => {
    const { downloads } = captureDownloads();
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);

    await user.click(screen.getByRole("button", { name: "Download QR (SVG)" }));

    expect(downloads).toEqual([{ name: "cassette-qr.svg", href: "blob:file-1" }]);
  });

  /** An `Image` that loads at once, and a canvas that records what is drawn on it. */
  function stubCanvas(options: { png?: boolean; imageFails?: boolean } = {}) {
    const { png = true, imageFails = false } = options;
    vi.stubGlobal(
      "Image",
      class {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {
          queueMicrotask(() => (imageFails ? this.onerror?.() : this.onload?.()));
        }
      },
    );
    const context = { drawImage: vi.fn(), imageSmoothingEnabled: true };
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(context as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (callback: BlobCallback) {
      callback(png ? new Blob(["png-bytes"], { type: "image/png" }) : null);
    });
    return { context, getContext };
  }

  it("downloads the QR code as a PNG drawn from the SVG on a canvas", async () => {
    const { created, downloads } = captureDownloads();
    const { context } = stubCanvas();
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);

    await user.click(screen.getByRole("button", { name: "Download QR (PNG)" }));

    await waitFor(() => expect(downloads).toEqual([{ name: "cassette-qr.png", href: "blob:file-2" }]));
    // First the SVG went through a Blob URL to be loaded as an image, then the PNG was offered.
    expect(created[0].type).toBe("image/svg+xml;charset=utf-8");
    const markup = await readText(created[0]);
    expect(markup).toContain('width="1024"');
    expect(markup).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(created[1].type).toBe("image/png");
    expect(context.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1024, 1024);
    // Sharp modules: no smoothing.
    expect(context.imageSmoothingEnabled).toBe(false);
    // The Blob URL used to load the SVG is released.
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:file-1");
  });

  it("says so, and offers no file, when the PNG cannot be made", async () => {
    const { downloads } = captureDownloads();
    stubCanvas({ png: false });
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);

    await user.click(screen.getByRole("button", { name: "Download QR (PNG)" }));

    expect(await screen.findByText(QR_PNG_FAILED_MESSAGE)).toBeInTheDocument();
    expect(downloads).toEqual([]);
  });

  it("says so when the SVG image does not load", async () => {
    const { downloads } = captureDownloads();
    stubCanvas({ imageFails: true });
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);

    await user.click(screen.getByRole("button", { name: "Download QR (PNG)" }));

    expect(await screen.findByText(QR_PNG_FAILED_MESSAGE)).toBeInTheDocument();
    expect(downloads).toEqual([]);
  });
});

describe("SharePanel: native share", () => {
  const shareButton = () => screen.queryByRole("button", { name: "Share…" });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "share");
  });

  const stubShare = (impl: () => Promise<void>) => {
    const share = vi.fn(impl);
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    return share;
  };

  it("is hidden when the browser has no Web Share API", () => {
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    expect(shareButton()).not.toBeInTheDocument();
  });

  it("shares the title, a text and the link where the browser has the Web Share API", async () => {
    const share = stubShare(() => Promise.resolve());
    const user = userEvent.setup();
    const design = { ...DEFAULT_TAPE_DESIGN, j_card: { ...DEFAULT_TAPE_DESIGN.j_card, title: "Road trip" } };
    render(<SharePanel tape={tape({ design })} baseUrl={BASE} />);

    await user.click(shareButton() as HTMLElement);

    expect(share).toHaveBeenCalledTimes(1);
    expect(share).toHaveBeenCalledWith({
      title: "Cassette — Road trip",
      text: "Here's a tape I made on Cassette: “Road trip”.",
      url: linkValue(),
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("says nothing when the user dismisses the share sheet (AbortError)", async () => {
    stubShare(() => Promise.reject(new DOMException("closed", "AbortError")));
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);

    await user.click(shareButton() as HTMLElement);

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a neutral message for any other error, without the raw error", async () => {
    stubShare(() => Promise.reject(new Error("secret internal detail")));
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);

    await user.click(shareButton() as HTMLElement);

    expect(await screen.findByRole("status")).toHaveTextContent(NATIVE_SHARE_FAILED_MESSAGE);
    expect(screen.queryByText(/secret internal detail/)).not.toBeInTheDocument();
  });

  it("is disabled, with the reason, when the tape is too big", () => {
    stubShare(() => Promise.resolve());
    render(<SharePanel tape={tape({ side_a: manyTracks(100) })} baseUrl={BASE} />);
    expect(shareButton()).toBeDisabled();
    expect(shareButton()).toHaveAccessibleDescription(expect.stringContaining("too big to share as a link"));
  });
});

describe("SharePanel: quick links", () => {
  const list = () => screen.getByRole("list", { name: "Send through another app" });
  const design = { ...DEFAULT_TAPE_DESIGN, j_card: { ...DEFAULT_TAPE_DESIGN.j_card, title: "Rock & Roll" } };

  it("offers Email, WhatsApp, Telegram and X, each in a new tab with noopener noreferrer", () => {
    render(<SharePanel tape={tape({ design })} baseUrl={BASE} />);
    const links = within(list()).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Email", "WhatsApp", "Telegram", "X"]);
    for (const link of links) {
      expect(link).toHaveAttribute("target", "_blank");
      const rel = (link.getAttribute("rel") ?? "").split(/\s+/);
      expect(rel).toContain("noopener");
      expect(rel).toContain("noreferrer");
    }
  });

  it("encodes the share URL in every link", () => {
    render(<SharePanel tape={tape({ design })} baseUrl={BASE} />);
    const url = linkValue();
    const encoded = encodeURIComponent(url);
    const href = (name: string) => within(list()).getByRole("link", { name }).getAttribute("href") as string;

    // The fragment's # and = are encoded, so the link does not end at the #.
    expect(encoded).toContain("%23s%3D");
    expect(href("Telegram").startsWith(`https://t.me/share/url?url=${encoded}`)).toBe(true);
    expect(href("X").startsWith(`https://x.com/intent/post?url=${encoded}`)).toBe(true);
    expect(href("WhatsApp").startsWith("https://wa.me/?text=")).toBe(true);
    expect(decodeURIComponent(href("WhatsApp").slice("https://wa.me/?text=".length))).toContain(url);
    expect(href("Email").startsWith("mailto:?subject=")).toBe(true);
    expect(new URLSearchParams(href("Email").slice("mailto:?".length)).get("body")).toContain(url);
    // The title has an & in it: it is encoded too.
    expect(new URLSearchParams(href("Email").slice("mailto:?".length)).get("subject")).toBe(
      "Cassette — Rock & Roll",
    );
    for (const name of ["Email", "WhatsApp", "Telegram", "X"]) {
      expect(href(name)).not.toMatch(/[\s#]/);
    }
  });

  it("puts the privacy note above the links, and ties each link to it", () => {
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    const note = screen.getByText(QUICK_LINKS_PRIVACY_NOTE);
    expect(QUICK_LINKS_PRIVACY_NOTE).toBe(
      "Sharing through these apps sends the link, including your tape and any contact info, to that service.",
    );
    expect(note.compareDocumentPosition(list()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(list()).getByRole("link", { name: "WhatsApp" })).toHaveAccessibleDescription(
      QUICK_LINKS_PRIVACY_NOTE,
    );
  });

  it("follows the link as the contact changes", async () => {
    const user = userEvent.setup();
    render(<SharePanel tape={tape()} baseUrl={BASE} />);
    const before = within(list()).getByRole("link", { name: "Telegram" }).getAttribute("href");
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Ana");
    expect(within(list()).getByRole("link", { name: "Telegram" }).getAttribute("href")).not.toBe(before);
  });

  it("turns into disabled buttons, with no links, when the tape is too big", () => {
    render(<SharePanel tape={tape({ side_a: manyTracks(100) })} baseUrl={BASE} />);
    expect(within(list()).queryByRole("link")).not.toBeInTheDocument();
    const buttons = within(list()).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["Email", "WhatsApp", "Telegram", "X"]);
    for (const button of buttons) expect(button).toBeDisabled();
  });
});

describe("SharePanel: a tape that is too big", () => {
  it("keeps every action in view and disabled, and names what to remove", () => {
    render(<SharePanel tape={tape({ side_a: manyTracks(100) })} baseUrl={BASE} />);
    const reason = screen.getByRole("status");
    expect(reason).toHaveTextContent(/too big to share as a link \(\d+ of 1000 characters\)/);
    expect(reason).toHaveTextContent(/Remove some tracks/);
    // The size meter's own advice on the biggest part.
    expect(screen.getByText(OVERAGE_HINTS.tracks)).toBeInTheDocument();

    for (const name of ["Copy link", "Download QR (SVG)", "Download QR (PNG)"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
    expect(screen.queryByLabelText("Share link")).not.toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "QR code for this tape's share link" })).not.toBeInTheDocument();
  });

  it("points the disabled actions at the reason", () => {
    render(<SharePanel tape={tape({ side_a: manyTracks(100) })} baseUrl={BASE} />);
    for (const name of ["Copy link", "Download QR (SVG)", "Download QR (PNG)"]) {
      expect(screen.getByRole("button", { name })).toHaveAccessibleDescription(
        expect.stringContaining("too big to share as a link"),
      );
    }
  });

  it("keeps the contact form, so the contact can be removed to fit", () => {
    render(<SharePanel tape={tape({ side_a: manyTracks(100) })} baseUrl={BASE} />);
    expect(screen.getByRole("textbox", { name: "Name" })).toBeEnabled();
  });

  it("brings the actions back when the tape fits again", () => {
    const { rerender } = render(<SharePanel tape={tape({ side_a: manyTracks(100) })} baseUrl={BASE} />);
    expect(screen.getByRole("button", { name: "Copy link" })).toBeDisabled();
    rerender(<SharePanel tape={tape()} baseUrl={BASE} />);
    expect(screen.getByRole("button", { name: "Copy link" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Download QR (PNG)" })).toBeEnabled();
  });
});
