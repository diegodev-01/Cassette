import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { measureShare } from "../share/measure";
import { NFC_MAX_URL_BYTES } from "../share/nfc";
import {
  BASE,
  CONTACT,
  designWithText,
  largestTapeUnder,
  smallestTapeFrom,
  tapeWith,
} from "../test/shareTapes";
import {
  OVERAGE_HINTS,
  OVER_MESSAGE,
  SHARE_METER_DELAY_MS,
  ShareSizeMeter,
} from "./ShareSizeMeter";

// Track counts that land in each state (default design, no contact).
const OK_COUNT = 20;
const WARNING_COUNT = smallestTapeFrom(850);
const WARNING_COUNT_2 = WARNING_COUNT + 1;
const OVER_COUNT = smallestTapeFrom(1001);
const OVER_COUNT_2 = OVER_COUNT + 3;

const length = (count: number) => measureShare(tapeWith(count), undefined, BASE).length;

const meter = () => screen.getByRole("group", { name: "Share size" });
const status = () => screen.getByRole("status");

function renderMeter(count: number | null, extra: { contact?: typeof CONTACT } = {}) {
  const view = (n: number | null, contact?: typeof CONTACT) => (
    <ShareSizeMeter tape={n === null ? null : tapeWith(n)} contact={contact} baseUrl={BASE} />
  );
  const utils = render(view(count, extra.contact));
  return {
    ...utils,
    update: (n: number | null, contact?: typeof CONTACT) => {
      utils.rerender(view(n, contact));
      // The meter reads the tape once it has stopped changing.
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
});

describe("ShareSizeMeter", () => {
  it("fixtures land in the state they are named for", () => {
    expect(length(OK_COUNT)).toBeLessThan(850);
    expect(length(WARNING_COUNT)).toBeGreaterThanOrEqual(850);
    expect(length(WARNING_COUNT_2)).toBeLessThanOrEqual(1000);
    expect(length(OVER_COUNT)).toBeGreaterThan(1000);
    expect(length(WARNING_COUNT_2)).not.toBe(length(WARNING_COUNT));
    expect(length(OVER_COUNT_2)).not.toBe(length(OVER_COUNT));
  });

  it("reads 'Shareable link: n / 1000' in the normal state, with no warning", () => {
    renderMeter(OK_COUNT);
    expect(within(meter()).getByText(`Shareable link: ${length(OK_COUNT)} / 1000`)).toBeInTheDocument();
    expect(meter()).toHaveAttribute("data-state", "ok");
    expect(within(meter()).queryByText(/nearly full/)).toBeNull();
    expect(within(meter()).queryByText(OVER_MESSAGE)).toBeNull();
  });

  it("warns in words, not only colour, from 85% of the limit", () => {
    renderMeter(WARNING_COUNT);
    expect(meter()).toHaveAttribute("data-state", "warning");
    expect(
      within(meter()).getByText(`Shareable link: ${length(WARNING_COUNT)} / 1000 (nearly full)`),
    ).toBeInTheDocument();
  });

  it("says the tape is too big over the limit, and names what would fix it", () => {
    renderMeter(OVER_COUNT);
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
    renderMeter(largestTapeUnder(940), { contact: CONTACT });
    expect(within(meter()).getByText(OVERAGE_HINTS.contact)).toBeInTheDocument();
  });

  it("does not look for a contributor while the tape fits", () => {
    renderMeter(WARNING_COUNT, { contact: undefined });
    for (const hint of Object.values(OVERAGE_HINTS)) {
      expect(within(meter()).queryByText(hint)).toBeNull();
    }
  });

  it("shows nothing to measure, and no meter, when there is no tape", () => {
    renderMeter(null);
    expect(screen.queryByRole("group", { name: "Share size" })).toBeNull();
    expect(screen.queryByText(/Shareable link/)).toBeNull();
  });

  it("does not add colour-only information: every state has an icon and text", () => {
    const { update } = renderMeter(OK_COUNT);
    expect(meter().textContent).toContain("✓");
    update(WARNING_COUNT);
    expect(meter().textContent).toContain("⚠");
    update(OVER_COUNT);
    expect(meter().textContent).toContain("✖");
  });
});

describe("ShareSizeMeter: update timing", () => {
  it("reads the tape after it stops changing, not on every change", () => {
    const { rerender } = renderMeter(OK_COUNT);
    const view = (n: number) => <ShareSizeMeter tape={tapeWith(n)} baseUrl={BASE} />;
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

describe("ShareSizeMeter: announcements", () => {
  it("is a polite live region that starts quiet, even when the tape starts over the limit", () => {
    renderMeter(OVER_COUNT);
    expect(status()).toHaveAttribute("aria-live", "polite");
    expect(status()).toBeEmptyDOMElement();
  });

  it("is outside the visible meter, which is not a live region", () => {
    renderMeter(OK_COUNT);
    expect(meter()).not.toHaveAttribute("aria-live");
    expect(meter().querySelector("[aria-live]")).toBeNull();
    expect(meter().contains(status())).toBe(false);
  });

  it("announces when the state changes, and only then", () => {
    const { update } = renderMeter(OK_COUNT);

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
    expect(within(meter()).getByText(`Shareable link: ${length(WARNING_COUNT_2)} / 1000 (nearly full)`)).toBeInTheDocument();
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
    const { update } = renderMeter(OK_COUNT);
    update(OVER_COUNT);
    expect(status()).toHaveTextContent(OVER_MESSAGE);
  });

  it("does not announce while the change is still being typed", () => {
    const { rerender } = renderMeter(OK_COUNT);
    rerender(<ShareSizeMeter tape={tapeWith(OVER_COUNT)} baseUrl={BASE} />);
    expect(status()).toBeEmptyDOMElement();
    act(() => {
      vi.advanceTimersByTime(SHARE_METER_DELAY_MS);
    });
    expect(status()).toHaveTextContent(OVER_MESSAGE);
  });

  it("does not announce when the tape appears or goes away", () => {
    const { update } = renderMeter(null);
    update(OVER_COUNT);
    expect(status()).toBeEmptyDOMElement();
    update(null);
    expect(status()).toBeEmptyDOMElement();
  });
});

describe("ShareSizeMeter: NFC hint", () => {
  function installNfc() {
    vi.stubGlobal("NDEFReader", class {});
    vi.stubGlobal("isSecureContext", true);
  }

  it("is not shown when Web NFC is not supported", () => {
    renderMeter(OK_COUNT);
    expect(screen.queryByText(/NFC tag/)).toBeNull();
  });

  it("says the tag fits when the link is under the tag capacity", () => {
    installNfc();
    renderMeter(OK_COUNT);
    expect(within(meter()).getByText("NFC tag: fits")).toBeInTheDocument();
  });

  it("says the tag is too big between the tag capacity and the link limit", () => {
    installNfc();
    const count = smallestTapeFrom(NFC_MAX_URL_BYTES + 1);
    renderMeter(count);
    expect(meter()).toHaveAttribute("data-state", "warning");
    expect(within(meter()).getByText("NFC tag: too big")).toBeInTheDocument();
  });
});

describe("ShareSizeMeter: designs", () => {
  it("counts the label text of the design", () => {
    const base = largestTapeUnder(940);
    const { rerender } = render(<ShareSizeMeter tape={tapeWith(base)} baseUrl={BASE} />);
    expect(meter()).toHaveAttribute("data-state", "warning");
    rerender(<ShareSizeMeter tape={tapeWith(base, designWithText())} baseUrl={BASE} />);
    act(() => {
      vi.advanceTimersByTime(SHARE_METER_DELAY_MS);
    });
    expect(meter()).toHaveAttribute("data-state", "over");
    expect(within(meter()).getByText(OVERAGE_HINTS.labels)).toBeInTheDocument();
  });
});
