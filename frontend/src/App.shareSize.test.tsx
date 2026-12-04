import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as resolveApi from "./api/resolve";
import * as searchApi from "./api/search";
import App from "./App";
import { OVERAGE_HINTS, OVER_MESSAGE } from "./share/shareMessages";
import { measureShare } from "./share/measure";
import { currentBaseUrl, encodeShareUrl, type ShareableTape } from "./share/payload";
import { initialTapeState } from "./state/tapeReducer";
import { DEFAULT_TAPE_DESIGN } from "./domain/design";
import { openShare, selectStudioSection, selectTab } from "./test/console";
import { makeTrack } from "./test/fixtures";
import { largestTapeUnder, tapeWith } from "./test/shareTapes";
import type { Track } from "./types/track";

vi.mock("./api/search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api/search")>()),
  searchTracks: vi.fn(),
}));
vi.mock("./api/resolve", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api/resolve")>()),
  resolveTracks: vi.fn(),
}));
vi.mock("./api/sideB", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api/sideB")>()),
  recommendSideB: vi.fn(),
}));

const searchMock = vi.mocked(searchApi.searchTracks);
const resolveMock = vi.mocked(resolveApi.resolveTracks);

// Ten digits, like real ids, so each track adds a realistic amount to the link.
const track = (id: number) =>
  makeTrack({ track_id: `dz_${3135556000 + id * 7919}`, title: `Song ${id}`, duration_sec: 120 });

const meterGroup = () => screen.queryByRole("group", { name: "Share size" });
const meterLength = (): number => {
  const text = within(screen.getByRole("group", { name: "Share size" })).getByText(/^Shareable link: /).textContent ?? "";
  const match = /Shareable link: (\d+) \/ 1000/.exec(text);
  if (!match) throw new Error(`unexpected meter text: ${text}`);
  return Number(match[1]);
};

/** The link length the meter settles on for a tape of `tracks` on Side A with the default design. */
function settledLength(tracks: Track[]): number {
  const tape: ShareableTape = {
    format: initialTapeState.format,
    side_a: tracks.map((item) => ({ track_id: item.track_id })),
    side_b: [],
    design: DEFAULT_TAPE_DESIGN,
  };
  return measureShare(tape, undefined, currentBaseUrl()).length;
}

async function addTracks(user: ReturnType<typeof userEvent.setup>, results: Track[]) {
  await selectTab("Side A", user);
  searchMock.mockResolvedValue(results);
  const box = screen.getByRole("searchbox", { name: /search songs/i });
  await user.clear(box);
  await user.type(box, "query");
  for (const result of results) {
    await user.click(await screen.findByRole("button", { name: new RegExp(`add ${result.title} to side a`, "i") }));
  }
}

/** Puts `text` in a field in one input event, like pasting it. */
async function paste(user: ReturnType<typeof userEvent.setup>, name: string, text: string) {
  await user.click(screen.getByRole("textbox", { name }));
  await user.paste(text);
}

beforeEach(() => {
  searchMock.mockReset();
  resolveMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("App: share size in the share bar", () => {
  it("is not shown until Side A has a track", () => {
    render(<App />);
    expect(meterGroup()).toBeNull();
  });

  it("follows the tracks on the tape", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addTracks(user, [track(1)]);
    await waitFor(() => expect(meterGroup()).not.toBeNull());
    const one = meterLength();

    await addTracks(user, [track(2), track(3)]);
    // The meter is debounced, so wait for the 3-track value itself. Waiting for "more than one"
    // can read the 2-track value while track 3 is still pending, which makes the removal check
    // below compare against a stale baseline.
    const three = settledLength([track(1), track(2), track(3)]);
    expect(three).toBeGreaterThan(one);
    await waitFor(() => expect(meterLength()).toBe(three), { timeout: 3000 });

    await user.click(screen.getByRole("button", { name: /remove song 3/i }));
    await waitFor(() => expect(meterLength()).toBeLessThan(three));
  });

  it("follows the design text", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addTracks(user, [track(1)]);
    await waitFor(() => expect(meterGroup()).not.toBeNull());
    const plain = meterLength();

    await selectTab("Studio", user);
    await selectStudioSection("Text", user);
    await user.type(screen.getByRole("textbox", { name: "J-Card title" }), "Summer road trip");
    await waitFor(() => expect(meterLength()).toBeGreaterThan(plain));
    const titled = meterLength();

    await user.type(screen.getByRole("textbox", { name: "Dedication" }), "For Ana, with love");
    await waitFor(() => expect(meterLength()).toBeGreaterThan(titled));

    await user.clear(screen.getByRole("textbox", { name: "J-Card title" }));
    await user.clear(screen.getByRole("textbox", { name: "Dedication" }));
    await waitFor(() => expect(meterLength()).toBe(plain));
  });

  it("follows the contact typed in the Share modal", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addTracks(user, [track(1)]);
    await waitFor(() => expect(meterGroup()).not.toBeNull());
    const without = meterLength();

    await openShare(user);
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Maria Fernandez");
    await waitFor(() => expect(meterLength()).toBeGreaterThan(without));
    const named = meterLength();

    await user.type(screen.getByRole("textbox", { name: "Email" }), "maria.fernandez@example.com");
    await waitFor(() => expect(meterLength()).toBeGreaterThan(named));

    await user.clear(screen.getByRole("textbox", { name: "Name" }));
    await user.clear(screen.getByRole("textbox", { name: "Email" }));
    await waitFor(() => expect(meterLength()).toBe(without));
  });

  it("warns, then says it is too big, when a contact pushes a tape over, without blocking editing", async () => {
    const user = userEvent.setup();
    // A shared tape of many short tracks that fits with a little room to spare.
    const count = largestTapeUnder(930);
    const tape = tapeWith(count);
    const shared = encodeShareUrl(tape, undefined, "http://localhost:3000/");
    if (!shared.ok) throw new Error("the test tape must fit");
    window.history.replaceState(null, "", `/${shared.url.slice(shared.url.indexOf("#"))}`);
    resolveMock.mockImplementation(async (ids) =>
      ids.map((id) => makeTrack({ track_id: id, title: `Song ${id}`, duration_sec: 20 })),
    );
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Open" }));

    await waitFor(() => expect(meterGroup()).toHaveAttribute("data-state", "warning"));
    const nearFull = meterLength();
    expect(nearFull).toBeLessThanOrEqual(1000);

    // Pasted, not typed: each keystroke re-renders the app and re-encodes the Share modal link
    // (that part is not debounced), which took about 2 s for these 62 characters.
    await openShare(user);
    await paste(user, "Name", "Maria Fernandez");
    await paste(user, "Email", "maria.fernandez@example.com");
    await paste(user, "Phone", "+34 600 123 456");

    await waitFor(() => expect(meterGroup()).toHaveAttribute("data-state", "over"));
    expect(meterLength()).toBeGreaterThan(1000);
    expect(within(meterGroup()!).getByText(OVER_MESSAGE)).toBeInTheDocument();
    expect(within(meterGroup()!).getByText(OVERAGE_HINTS.contact)).toBeInTheDocument();
    // Announced once, by the polite live region of the share bar.
    await waitFor(() => {
      const live = screen.getAllByRole("status").find((node) => node.textContent === OVER_MESSAGE);
      expect(live).toHaveAttribute("aria-live", "polite");
    });

    // The Share modal keeps its own refusal, and the tape can still be edited.
    expect(screen.getByText(/too big to share as a link/i)).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: /search songs/i })).toBeEnabled();
    await selectTab("Studio", user);
    await selectStudioSection("Text", user);
    expect(screen.getByRole("textbox", { name: "J-Card title" })).toBeEnabled();

    // Taking the contact out brings the tape back under the limit.
    for (const name of ["Name", "Email", "Phone"]) {
      await user.clear(screen.getByRole("textbox", { name }));
    }
    await waitFor(() => expect(meterGroup()).toHaveAttribute("data-state", "warning"));
    expect(meterLength()).toBe(nearFull);
  });
});
