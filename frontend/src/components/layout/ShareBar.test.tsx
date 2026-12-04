/// <reference types="node" />
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COPIED_MESSAGE, COPIED_RESET_MS } from "../../share/copy";
import { measureShare } from "../../share/measure";
import { NFC_MAX_URL_BYTES } from "../../share/nfc";
import { encodeShareUrl } from "../../share/payload";
import { OVERAGE_HINTS, OVER_MESSAGE } from "../../share/shareMessages";
import { SHARE_METER_DELAY_MS } from "../../share/useShareSize";
import {
  BASE,
  CONTACT,
  designWithText,
  largestTapeUnder,
  smallestTapeFrom,
  tapeWith,
} from "../../test/shareTapes";
import { CONTACT_REASON, EMPTY_REASON, STATUS_LABELS, ShareBar } from "./ShareBar";

// Track counts that land in each state (default design, no contact).
const OK_COUNT = 20;
const WARNING_COUNT = smallestTapeFrom(850);
const WARNING_COUNT_2 = WARNING_COUNT + 1;
const OVER_COUNT = smallestTapeFrom(1001);
const OVER_COUNT_2 = OVER_COUNT + 3;

const length = (count: number) => measureShare(tapeWith(count), undefined, BASE).length;

const bar = () => screen.getByRole("region", { name: "Share bar" });
const meter = () => screen.getByRole("group", { name: "Share size" });
const status = () => within(bar()).getByRole("status");
const copyButton = () => screen.getByRole("button", { name: "Copy link" });

interface BarOptions {
  contact?: typeof CONTACT;
  contactInvalid?: boolean;
  mobile?: boolean;
  onOpenShare?: () => void;
}

function renderBar(count: number | null, options: BarOptions = {}) {
  const shareButtonRef = createRef<HTMLButtonElement>();
  const view = (n: number | null, extra: BarOptions = options) => (
    <ShareBar
      tape={n === null ? null : tapeWith(n)}
      contact={extra.contact}
      contactInvalid={extra.contactInvalid}
      baseUrl={BASE}
      mobile={extra.mobile ?? false}
      onOpenShare={extra.onOpenShare ?? (() => {})}
      shareButtonRef={shareButtonRef}
    />
  );
  const utils = render(view(count));
  return {
    ...utils,
    shareButtonRef,
    update: (n: number | null, contact?: typeof CONTACT) => {
      utils.rerender(view(n, { ...options, contact }));
      // The bar reads the tape once it has stopped changing.
      act(() => {
        vi.advanceTimersByTime(SHARE_METER_DELAY_MS);
      });
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
});

describe("ShareBar: size readout", () => {
  it("fixtures land in the state they are named for", () => {
    expect(length(OK_COUNT)).toBeLessThan(850);
    expect(length(WARNING_COUNT)).toBeGreaterThanOrEqual(850);
    expect(length(WARNING_COUNT_2)).toBeLessThanOrEqual(1000);
    expect(length(OVER_COUNT)).toBeGreaterThan(1000);
    expect(length(WARNING_COUNT_2)).not.toBe(length(WARNING_COUNT));
    expect(length(OVER_COUNT_2)).not.toBe(length(OVER_COUNT));
  });

  it("reads 'n / 1000' in the normal state, with no warning", () => {
    renderBar(OK_COUNT);
    expect(within(meter()).getByText(`Shareable link: ${length(OK_COUNT)} / 1000`)).toBeInTheDocument();
    expect(screen.getByTestId("share-bar-readout")).toHaveTextContent(`${length(OK_COUNT)} / 1000`);
    expect(meter()).toHaveAttribute("data-state", "ok");
    expect(within(meter()).queryByText(/nearly full/)).toBeNull();
    expect(within(meter()).queryByText(OVER_MESSAGE)).toBeNull();
  });

  it("warns in words, not only colour, from 85% of the limit", () => {
    renderBar(WARNING_COUNT);
    expect(meter()).toHaveAttribute("data-state", "warning");
    expect(
      within(meter()).getByText(`Shareable link: ${length(WARNING_COUNT)} / 1000 (nearly full)`),
    ).toBeInTheDocument();
    // A warning still shares: the link is under the limit.
    expect(copyButton()).toBeEnabled();
    expect(within(bar()).getByText(STATUS_LABELS.ready)).toBeInTheDocument();
  });

  it("says the tape is too big over the limit, and names what would fix it", () => {
    renderBar(OVER_COUNT);
    expect(meter()).toHaveAttribute("data-state", "over");
    expect(OVER_MESSAGE).toBe(
      "Too big to share — remove the contact info, shorten the labels, or remove tracks",
    );
    expect(within(meter()).getByText(OVER_MESSAGE)).toBeInTheDocument();
    expect(within(meter()).getByText(`Shareable link: ${length(OVER_COUNT)} / 1000`)).toBeInTheDocument();
    // Tracks alone are too many here, so the hint says the track list is the biggest part.
    expect(within(meter()).getByText(OVERAGE_HINTS.tracks)).toBeInTheDocument();
  });

  it("names the contact as the biggest part when removing it would be enough", () => {
    renderBar(largestTapeUnder(940), { contact: CONTACT });
    expect(within(meter()).getByText(OVERAGE_HINTS.contact)).toBeInTheDocument();
  });

  it("does not look for a contributor while the tape fits", () => {
    renderBar(WARNING_COUNT, { contact: undefined });
    for (const hint of Object.values(OVERAGE_HINTS)) {
      expect(within(meter()).queryByText(hint)).toBeNull();
    }
  });

  it("shows nothing to measure, and no readout, when there is no tape", () => {
    renderBar(null);
    expect(screen.queryByRole("group", { name: "Share size" })).toBeNull();
    expect(screen.queryByText(/Shareable link/)).toBeNull();
  });

  it("does not add colour-only information: every state has an icon and text", () => {
    const { update } = renderBar(OK_COUNT);
    expect(meter().textContent).toContain("✓");
    update(WARNING_COUNT);
    expect(meter().textContent).toContain("⚠");
    update(OVER_COUNT);
    expect(meter().textContent).toContain("✖");
  });

  it("says the same thing once to assistive technology: the visible readout is aria-hidden", () => {
    renderBar(OK_COUNT);
    expect(screen.getByTestId("share-bar-readout")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("share-bar-url")).toHaveAttribute("aria-hidden", "true");
  });
});

describe("ShareBar: status LED and label", () => {
  it("is 'Add a track to share' with an unlit LED when there is no tape", () => {
    renderBar(null);
    expect(within(bar()).getByText("Add a track to share")).toBeInTheDocument();
    expect(bar()).toHaveAttribute("data-state", "empty");
    expect(bar().querySelector(".ui-sharebar-status")).toHaveAttribute("data-tone", "off");
  });

  it("is 'Ready to share' with a lit LED when the tape fits", () => {
    renderBar(OK_COUNT);
    expect(within(bar()).getByText("Ready to share")).toBeInTheDocument();
    expect(bar().querySelector(".ui-sharebar-status")).toHaveAttribute("data-tone", "ok");
  });

  it("is 'Too big to share' with a red LED when the tape is over the limit", () => {
    renderBar(OVER_COUNT);
    expect(within(bar()).getByText("Too big to share")).toBeInTheDocument();
    expect(bar().querySelector(".ui-sharebar-status")).toHaveAttribute("data-tone", "over");
  });

  it("is a warning LED, still 'Ready to share', from 85% of the limit", () => {
    renderBar(WARNING_COUNT);
    expect(bar().querySelector(".ui-sharebar-status")).toHaveAttribute("data-tone", "warning");
    expect(within(bar()).getByText("Ready to share")).toBeInTheDocument();
  });

  it("asks for the contact to be fixed when the form holds a contact that is not valid", () => {
    renderBar(OK_COUNT, { contactInvalid: true });
    expect(within(bar()).getByText("Fix the contact info")).toBeInTheDocument();
    expect(copyButton()).toBeDisabled();
    expect(copyButton()).toHaveAccessibleDescription(CONTACT_REASON);
  });
});

describe("ShareBar: the link", () => {
  it("shows the link in the VFD strip, and the same link is what Copy gives", () => {
    renderBar(OK_COUNT);
    const link = encodeShareUrl(tapeWith(OK_COUNT), undefined, BASE);
    if (!link.ok) throw new Error("the fixture must fit");
    expect(screen.getByTestId("share-bar-url")).toHaveTextContent(link.url);
    expect(screen.getByTestId("share-bar-url")).toHaveAttribute("title", link.url);
  });

  it("shows no link when the tape is too big or empty", () => {
    const { unmount } = renderBar(OVER_COUNT);
    expect(screen.getByTestId("share-bar-url")).toBeEmptyDOMElement();
    unmount();
    renderBar(null);
    expect(screen.getByTestId("share-bar-url")).toBeEmptyDOMElement();
  });

  it("truncates the link with an ellipsis on one line (CSS)", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/sharebar.css"), "utf8");
    expect(css).toMatch(/\.ui-sharebar-url\s*\{[^}]*overflow: hidden[^}]*white-space: nowrap[^}]*text-overflow: ellipsis/);
  });
});

describe("ShareBar: Copy link", () => {
  function stubClipboard(writeText: (text: string) => Promise<void> = async () => {}) {
    const write = vi.fn(writeText);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    return write;
  }

  it("copies the link in one click and says 'Copied!' in the polite live region", async () => {
    const write = stubClipboard();
    renderBar(OK_COUNT);
    const link = encodeShareUrl(tapeWith(OK_COUNT), undefined, BASE);
    if (!link.ok) throw new Error("the fixture must fit");

    fireEvent.click(copyButton());
    await act(async () => {});

    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(link.url);
    expect(COPIED_MESSAGE).toBe("Copied!");
    expect(status()).toHaveTextContent("Copied!");
    expect(status()).toHaveAttribute("aria-live", "polite");
    // It stays in the page, so a change of its text is announced.
    expect(status()).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(COPIED_RESET_MS);
    });
    expect(status()).toBeEmptyDOMElement();
  });

  it("falls back to execCommand, and says so when nothing works", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    const exec = vi.fn(() => false);
    Object.defineProperty(document, "execCommand", { value: exec, configurable: true });
    renderBar(OK_COUNT);

    fireEvent.click(copyButton());
    await act(async () => {});

    expect(exec).toHaveBeenCalledWith("copy");
    expect(status()).toHaveTextContent("Couldn't copy automatically. Select the link and copy it.");
    Reflect.deleteProperty(document, "execCommand");
  });

  it("is disabled, with the reason, when the tape is too big", () => {
    renderBar(OVER_COUNT);
    expect(copyButton()).toBeDisabled();
    expect(copyButton()).toHaveAccessibleDescription(
      expect.stringContaining(OVER_MESSAGE),
    );
  });

  it("is disabled, with the reason, when there is no tape", () => {
    renderBar(null);
    expect(copyButton()).toBeDisabled();
    expect(EMPTY_REASON).toBe("Add a track to Side A to share the tape.");
    expect(copyButton()).toHaveAccessibleDescription(EMPTY_REASON);
  });

  it("copies nothing when disabled", async () => {
    const write = stubClipboard();
    renderBar(OVER_COUNT);
    fireEvent.click(copyButton());
    await act(async () => {});
    expect(write).not.toHaveBeenCalled();
  });

  it("copies the link that is current now, not the one from before the last change settled", async () => {
    const write = stubClipboard();
    const { rerender } = renderBar(OK_COUNT);
    rerender(
      <ShareBar
        tape={tapeWith(OK_COUNT + 1)}
        baseUrl={BASE}
        mobile={false}
        onOpenShare={() => {}}
        shareButtonRef={createRef()}
      />,
    );
    fireEvent.click(copyButton());
    await act(async () => {});
    const latest = encodeShareUrl(tapeWith(OK_COUNT + 1), undefined, BASE);
    if (!latest.ok) throw new Error("the fixture must fit");
    expect(write).toHaveBeenCalledWith(latest.url);
  });
});

describe("ShareBar: Share…", () => {
  it("opens the Share modal, and is the button focus goes back to", () => {
    const onOpenShare = vi.fn();
    const { shareButtonRef } = renderBar(OK_COUNT, { onOpenShare });
    const button = screen.getByRole("button", { name: "Share…" });
    expect(shareButtonRef.current).toBe(button);
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(button);
    expect(onOpenShare).toHaveBeenCalledTimes(1);
  });

  it("stays enabled when the tape is too big or empty, so the modal can say why", () => {
    const { unmount } = renderBar(OVER_COUNT);
    expect(screen.getByRole("button", { name: "Share…" })).toBeEnabled();
    unmount();
    renderBar(null);
    expect(screen.getByRole("button", { name: "Share…" })).toBeEnabled();
  });
});

describe("ShareBar: mobile", () => {
  it("is a strip with the LED and label, the size and Copy: no link text and no Share…", () => {
    renderBar(OK_COUNT, { mobile: true });
    expect(bar()).toHaveAttribute("data-variant", "mobile");
    expect(within(bar()).getByText("Ready to share")).toBeInTheDocument();
    expect(meter()).toBeInTheDocument();
    expect(copyButton()).toBeEnabled();
    expect(screen.queryByTestId("share-bar-url")).toBeNull();
    expect(screen.queryByRole("button", { name: "Share…" })).toBeNull();
    expect(within(bar()).getAllByRole("button")).toHaveLength(1);
  });

  it("is 28px tall, with a hit area of 44px for Copy (CSS)", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/sharebar.css"), "utf8");
    expect(css).toMatch(/\.ui-sharebar\[data-variant="mobile"\]\s*\{[^}]*--sharebar-h:\s*1\.75rem/);
    expect(css).toMatch(/\.ui-sharebar\s*\{[^}]*--sharebar-h:\s*2\.125rem/);
    expect(css).toMatch(
      /@media \(max-width: 767\.98px\), \(pointer: coarse\)\s*\{\s*\.ui-sharebar-btn\s*\{[^}]*min-width: 2\.75rem[^}]*min-height: 2\.75rem/,
    );
  });

  it("says how to copy when copying fails, since there is no link to select", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    Object.defineProperty(document, "execCommand", { value: vi.fn(() => false), configurable: true });
    renderBar(OK_COUNT, { mobile: true });
    fireEvent.click(copyButton());
    await act(async () => {});
    expect(status()).toHaveTextContent("Couldn't copy automatically. Open Share to copy the link.");
    Reflect.deleteProperty(document, "execCommand");
  });
});

describe("ShareBar: update timing", () => {
  it("reads the tape after it stops changing, not on every change", () => {
    const { rerender } = renderBar(OK_COUNT);
    const view = (n: number) => (
      <ShareBar
        tape={tapeWith(n)}
        baseUrl={BASE}
        mobile={false}
        onOpenShare={() => {}}
        shareButtonRef={createRef()}
      />
    );
    rerender(view(OK_COUNT + 1));
    act(() => {
      vi.advanceTimersByTime(SHARE_METER_DELAY_MS - 1);
    });
    expect(screen.getByText(`Shareable link: ${length(OK_COUNT)} / 1000`)).toBeInTheDocument();
    // Another change restarts the wait.
    rerender(view(OK_COUNT + 2));
    act(() => {
      vi.advanceTimersByTime(SHARE_METER_DELAY_MS - 1);
    });
    expect(screen.getByText(`Shareable link: ${length(OK_COUNT)} / 1000`)).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText(`Shareable link: ${length(OK_COUNT + 2)} / 1000`)).toBeInTheDocument();
  });
});

describe("ShareBar: announcements", () => {
  it("is one polite live region that starts quiet, even when the tape starts over the limit", () => {
    renderBar(OVER_COUNT);
    expect(within(bar()).getAllByRole("status")).toHaveLength(1);
    expect(status()).toHaveAttribute("aria-live", "polite");
    expect(status()).toBeEmptyDOMElement();
  });

  it("is outside the readout, which is not a live region", () => {
    renderBar(OK_COUNT);
    expect(meter()).not.toHaveAttribute("aria-live");
    expect(meter().querySelector("[aria-live]")).toBeNull();
    expect(meter().contains(status())).toBe(false);
  });

  it("announces when the state changes, and only then", () => {
    const { update } = renderBar(OK_COUNT);

    // A change that keeps the state says nothing.
    update(OK_COUNT + 1);
    expect(status()).toBeEmptyDOMElement();

    update(WARNING_COUNT);
    expect(status()).toHaveTextContent(
      `The share link is nearly full: ${length(WARNING_COUNT)} of 1000 characters.`,
    );

    // Still a warning, but a new length: the earlier announcement stays as it was.
    update(WARNING_COUNT_2);
    expect(meter()).toHaveAttribute("data-state", "warning");
    expect(
      within(meter()).getByText(`Shareable link: ${length(WARNING_COUNT_2)} / 1000 (nearly full)`),
    ).toBeInTheDocument();
    expect(status()).toHaveTextContent(`${length(WARNING_COUNT)} of 1000`);
    expect(status()).not.toHaveTextContent(`${length(WARNING_COUNT_2)} of 1000`);

    update(OVER_COUNT);
    expect(status()).toHaveTextContent(OVER_MESSAGE);
    const afterOver = status().textContent;

    update(OVER_COUNT_2);
    expect(meter()).toHaveAttribute("data-state", "over");
    expect(status().textContent).toBe(afterOver);

    update(OK_COUNT);
    expect(status()).toHaveTextContent("The tape fits in a share link again.");
  });

  it("announces a jump from ok straight to over", () => {
    const { update } = renderBar(OK_COUNT);
    update(OVER_COUNT);
    expect(status()).toHaveTextContent(OVER_MESSAGE);
  });

  it("does not announce while the change is still being typed", () => {
    const { rerender } = renderBar(OK_COUNT);
    rerender(
      <ShareBar
        tape={tapeWith(OVER_COUNT)}
        baseUrl={BASE}
        mobile={false}
        onOpenShare={() => {}}
        shareButtonRef={createRef()}
      />,
    );
    expect(status()).toBeEmptyDOMElement();
    act(() => {
      vi.advanceTimersByTime(SHARE_METER_DELAY_MS);
    });
    expect(status()).toHaveTextContent(OVER_MESSAGE);
  });

  it("does not announce when the tape appears or goes away", () => {
    const { update } = renderBar(null);
    update(OVER_COUNT);
    expect(status()).toBeEmptyDOMElement();
    update(null);
    expect(status()).toBeEmptyDOMElement();
  });
});

describe("ShareBar: NFC hint", () => {
  function installNfc() {
    vi.stubGlobal("NDEFReader", class {});
    vi.stubGlobal("isSecureContext", true);
  }

  it("is not shown when Web NFC is not supported", () => {
    renderBar(OK_COUNT);
    expect(screen.queryByText(/NFC tag/)).toBeNull();
  });

  it("says the tag fits when the link is under the tag capacity", () => {
    installNfc();
    renderBar(OK_COUNT);
    expect(within(meter()).getByText("NFC tag: fits")).toBeInTheDocument();
  });

  it("says the tag is too big between the tag capacity and the link limit", () => {
    installNfc();
    renderBar(smallestTapeFrom(NFC_MAX_URL_BYTES + 1));
    expect(meter()).toHaveAttribute("data-state", "warning");
    expect(within(meter()).getByText("NFC tag: too big")).toBeInTheDocument();
  });
});

describe("ShareBar: designs", () => {
  it("counts the label text of the design", () => {
    const base = largestTapeUnder(940);
    const view = (tape: ReturnType<typeof tapeWith>) => (
      <ShareBar tape={tape} baseUrl={BASE} mobile={false} onOpenShare={() => {}} shareButtonRef={createRef()} />
    );
    const { rerender } = render(view(tapeWith(base)));
    expect(meter()).toHaveAttribute("data-state", "warning");
    rerender(view(tapeWith(base, designWithText())));
    act(() => {
      vi.advanceTimersByTime(SHARE_METER_DELAY_MS);
    });
    expect(meter()).toHaveAttribute("data-state", "over");
    expect(within(meter()).getByText(OVERAGE_HINTS.labels)).toBeInTheDocument();
  });
});
