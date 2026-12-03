import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NFC_MAX_URL_BYTES, NFC_MESSAGES, nfcErrorMessage, urlByteLength } from "../share/nfc";
import { NfcWrite } from "./NfcWrite";

const URL_OK = "https://mixtape.test/#s=NoIgDgpgJgBAbgSwHYBdoHsDmAnAhgZxwEYBmAWgBoBWXEgGwE5CAmAdgGZNEBjAWwBdswAHQBzAK4AHCDADMAThpA";

interface Call {
  message: NDEFMessageInit;
  options: NDEFWriteOptions | undefined;
}

/** A fake `NDEFReader`. `behavior` decides how each write ends. */
function installNfc(behavior: (call: Call) => Promise<void> = () => Promise.resolve()) {
  const calls: Call[] = [];
  let constructed = 0;
  class MockNDEFReader {
    constructor() {
      constructed += 1;
    }
    write(message: NDEFMessageInit, options?: NDEFWriteOptions): Promise<void> {
      const call = { message, options };
      calls.push(call);
      return behavior(call);
    }
  }
  vi.stubGlobal("NDEFReader", MockNDEFReader);
  vi.stubGlobal("isSecureContext", true);
  return { calls, constructed: () => constructed };
}

const domError = (name: string, message = "raw browser text") => new DOMException(message, name);

/** A write that stays pending until the signal aborts, as a real tag write does. */
const pendingUntilAborted = (call: Call) =>
  new Promise<void>((_resolve, reject) => {
    call.options?.signal?.addEventListener("abort", () => reject(domError("AbortError")));
  });

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("NfcWrite: support", () => {
  it("renders nothing when NDEFReader does not exist", () => {
    vi.stubGlobal("isSecureContext", true);
    expect("NDEFReader" in window).toBe(false);
    const { container } = render(<NfcWrite url={URL_OK} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing outside a secure context", () => {
    installNfc();
    vi.stubGlobal("isSecureContext", false);
    const { container } = render(<NfcWrite url={URL_OK} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the action when NDEFReader exists in a secure context", () => {
    installNfc();
    render(<NfcWrite url={URL_OK} />);
    expect(screen.getByRole("button", { name: "Write to NFC tag" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
  });
});

describe("NfcWrite: the byte cap", () => {
  const urlOfBytes = (bytes: number, filler = "a") => `https://m.test/#s=${filler.repeat(bytes - 18)}`;

  it("uses 868 bytes, measured in UTF-8", () => {
    expect(NFC_MAX_URL_BYTES).toBe(868);
    expect(urlByteLength("abc")).toBe(3);
    expect(urlByteLength("é")).toBe(2);
    expect(urlByteLength("日")).toBe(3);
    expect(urlByteLength("😀")).toBe(4);
  });

  it("allows a URL of exactly 868 bytes", () => {
    installNfc();
    const url = urlOfBytes(868);
    expect(urlByteLength(url)).toBe(868);
    render(<NfcWrite url={url} />);
    expect(screen.getByRole("button", { name: "Write to NFC tag" })).toBeEnabled();
    expect(screen.queryByText(/standard NFC tag holds/)).not.toBeInTheDocument();
  });

  it("disables the write at 869 bytes and says why", async () => {
    const { calls } = installNfc();
    const url = urlOfBytes(869);
    render(<NfcWrite url={url} />);

    const button = screen.getByRole("button", { name: "Write to NFC tag" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/This link is 869 bytes, and a standard NFC tag holds 868/);
    expect(screen.getByText(/Remove some tracks or the contact info/)).toBeInTheDocument();

    fireEvent.click(button);
    expect(calls).toHaveLength(0);
  });

  it("counts bytes, not characters: a URL under 868 characters can be too long", () => {
    installNfc();
    const url = `https://m.test/#s=${"日".repeat(300)}`;
    expect(url.length).toBeLessThan(868);
    expect(urlByteLength(url)).toBeGreaterThan(868);
    render(<NfcWrite url={url} />);
    expect(screen.getByRole("button", { name: "Write to NFC tag" })).toBeDisabled();
  });

  it("allows many multi-byte characters while the bytes still fit", () => {
    installNfc();
    const url = `https://m.test/#s=${"é".repeat(400)}`; // 18 + 800 = 818 bytes
    expect(urlByteLength(url)).toBe(818);
    render(<NfcWrite url={url} />);
    expect(screen.getByRole("button", { name: "Write to NFC tag" })).toBeEnabled();
  });
});

describe("NfcWrite: writing", () => {
  it("writes a URL record, started inside the click handler", () => {
    const { calls, constructed } = installNfc(pendingUntilAborted);
    render(<NfcWrite url={URL_OK} />);

    // fireEvent runs the handler synchronously, so no await happens before this check.
    fireEvent.click(screen.getByRole("button", { name: "Write to NFC tag" }));

    expect(constructed()).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].message).toEqual({ records: [{ recordType: "url", data: URL_OK }] });
    expect(calls[0].options?.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0].options?.signal?.aborted).toBe(false);
  });

  it("shows 'Hold your phone near the tag…' and a Cancel button while writing", async () => {
    installNfc(pendingUntilAborted);
    const user = userEvent.setup();
    render(<NfcWrite url={URL_OK} />);

    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));

    expect(screen.getByRole("status")).toHaveTextContent("Hold your phone near the tag…");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Write to NFC tag" })).toBeDisabled();
  });

  it("does not start a second write while one is running", async () => {
    const { calls } = installNfc(pendingUntilAborted);
    const user = userEvent.setup();
    render(<NfcWrite url={URL_OK} />);
    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));
    fireEvent.click(screen.getByRole("button", { name: "Write to NFC tag" }));
    expect(calls).toHaveLength(1);
  });

  it("shows 'Tape written to the tag.' on success", async () => {
    installNfc();
    const user = userEvent.setup();
    render(<NfcWrite url={URL_OK} />);

    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));

    expect(await screen.findByText("Tape written to the tag.")).toBeInTheDocument();
    expect(NFC_MESSAGES.success).toBe("Tape written to the tag.");
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Write to NFC tag" })).toBeEnabled();
  });

  it("can write again after a success", async () => {
    const { calls } = installNfc();
    const user = userEvent.setup();
    render(<NfcWrite url={URL_OK} />);
    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));
    await screen.findByText("Tape written to the tag.");

    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));

    expect(calls).toHaveLength(2);
    expect(await screen.findByText("Tape written to the tag.")).toBeInTheDocument();
  });
});

describe("NfcWrite: errors", () => {
  it.each([
    ["NotAllowedError", "NFC permission was denied. Allow NFC for this site and try again."],
    ["NotSupportedError", "NFC isn't available on this device, or it's turned off."],
    ["AbortError", "Writing was cancelled."],
    ["NetworkError", "Couldn't write to the tag. It may be too small, or it moved away too soon."],
  ])("maps %s to a friendly message", async (name, message) => {
    installNfc(() => Promise.reject(domError(name, `raw ${name} text from the browser`)));
    const user = userEvent.setup();
    render(<NfcWrite url={URL_OK} />);

    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText(/raw .* text from the browser/)).not.toBeInTheDocument();
    expect(screen.queryByText("Tape written to the tag.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Write to NFC tag" })).toBeEnabled();
  });

  it.each([
    ["an unknown DOMException", () => domError("SecurityError", "secret details")],
    ["a plain Error", () => new Error("secret details")],
    ["a TypeError", () => new TypeError("secret details")],
    ["a string", () => "secret details"],
    ["undefined", () => undefined],
  ])("shows a generic message for %s, never the raw error", async (_name, makeError) => {
    installNfc(() => Promise.reject(makeError()));
    const user = userEvent.setup();
    render(<NfcWrite url={URL_OK} />);

    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));

    expect(await screen.findByText("Couldn't write to the tag. Try again.")).toBeInTheDocument();
    expect(screen.queryByText(/secret details/)).not.toBeInTheDocument();
  });

  it("maps an error thrown by the NDEFReader constructor too", async () => {
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal(
      "NDEFReader",
      class {
        constructor() {
          throw domError("NotSupportedError", "no hardware");
        }
      },
    );
    const user = userEvent.setup();
    render(<NfcWrite url={URL_OK} />);

    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));

    expect(await screen.findByText(NFC_MESSAGES.notSupported)).toBeInTheDocument();
    expect(screen.queryByText(/no hardware/)).not.toBeInTheDocument();
  });

  it("lets the user try again after an error", async () => {
    let attempt = 0;
    const { calls } = installNfc(() => (attempt++ === 0 ? Promise.reject(domError("NetworkError")) : Promise.resolve()));
    const user = userEvent.setup();
    render(<NfcWrite url={URL_OK} />);
    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));
    await screen.findByText(NFC_MESSAGES.network);

    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));

    expect(await screen.findByText("Tape written to the tag.")).toBeInTheDocument();
    expect(screen.queryByText(NFC_MESSAGES.network)).not.toBeInTheDocument();
    expect(calls).toHaveLength(2);
  });

  it("nfcErrorMessage never returns the error text", () => {
    for (const error of [new Error("x"), domError("NetworkError", "y"), null, 5, { name: "AbortError", message: "z" }]) {
      expect(nfcErrorMessage(error)).not.toMatch(/^[xyz]$/);
    }
    expect(nfcErrorMessage({ name: "AbortError" })).toBe(NFC_MESSAGES.aborted);
  });
});

describe("NfcWrite: cancel", () => {
  it("aborts the write through the signal and says it was cancelled", async () => {
    const { calls } = installNfc(pendingUntilAborted);
    const user = userEvent.setup();
    render(<NfcWrite url={URL_OK} />);
    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));
    const signal = calls[0].options?.signal as AbortSignal;
    expect(signal.aborted).toBe(false);

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(signal.aborted).toBe(true);
    expect(await screen.findByText("Writing was cancelled.")).toBeInTheDocument();
    expect(screen.queryByText(/Hold your phone/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Write to NFC tag" })).toBeEnabled();
  });

  it("uses a new signal for the next write", async () => {
    const { calls } = installNfc(pendingUntilAborted);
    const user = userEvent.setup();
    render(<NfcWrite url={URL_OK} />);
    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findByText("Writing was cancelled.");

    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));

    expect(calls).toHaveLength(2);
    expect(calls[1].options?.signal).not.toBe(calls[0].options?.signal);
    expect(calls[1].options?.signal?.aborted).toBe(false);
  });

  it("aborts an unfinished write when it goes away", async () => {
    const { calls } = installNfc(pendingUntilAborted);
    const user = userEvent.setup();
    const { unmount } = render(<NfcWrite url={URL_OK} />);
    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));

    unmount();

    expect(calls[0].options?.signal?.aborted).toBe(true);
  });

  it("aborts an unfinished write when the link changes, and does not report it for the new link", async () => {
    const { calls } = installNfc(pendingUntilAborted);
    const user = userEvent.setup();
    const { rerender } = render(<NfcWrite url={URL_OK} />);
    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));

    await act(async () => {
      rerender(<NfcWrite url={`${URL_OK}x`} />);
    });

    expect(calls[0].options?.signal?.aborted).toBe(true);
    expect(screen.queryByText(/Hold your phone/)).not.toBeInTheDocument();
    expect(screen.queryByText("Writing was cancelled.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Write to NFC tag" })).toBeEnabled();
  });

  it("forgets a finished result when the link changes", async () => {
    installNfc();
    const user = userEvent.setup();
    const { rerender } = render(<NfcWrite url={URL_OK} />);
    await user.click(screen.getByRole("button", { name: "Write to NFC tag" }));
    await screen.findByText("Tape written to the tag.");

    rerender(<NfcWrite url={`${URL_OK}x`} />);

    expect(screen.queryByText("Tape written to the tag.")).not.toBeInTheDocument();
  });
});
