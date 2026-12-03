import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TAPE_DESIGN } from "../domain/design";
import { MAX_SHARE_URL_LENGTH, decodeSharePayload, type ShareableTape } from "../share/payload";
import { CONTACT_WARNING, SharePanel } from "./SharePanel";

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
    expect(screen.queryByRole("button", { name: "Copy link" })).not.toBeInTheDocument();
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
    expect(screen.getByRole("status")).toHaveTextContent("Link copied.");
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
    expect(screen.getByRole("status")).toHaveTextContent("Link copied.");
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
    expect(screen.getByRole("status")).toHaveTextContent("Link copied.");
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
    expect(screen.queryByRole("button", { name: "Download QR (SVG)" })).not.toBeInTheDocument();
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
