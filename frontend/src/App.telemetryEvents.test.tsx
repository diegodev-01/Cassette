import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as resolveApi from "./api/resolve";
import * as searchApi from "./api/search";
import * as sideBApi from "./api/sideB";
import { reportTapeShared, reportTrackPlayed } from "./api/telemetry";
import App from "./App";
import { languageLabel } from "./domain/language";
import { flush, makeHarness, type PlayerHarness } from "./test/fakeAudio";
import { openShare, selectTab } from "./test/console";
import { makeSideBResponse, makeTrack } from "./test/fixtures";
import type { LanguageCode, SideBEntry } from "./types/sideB";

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
  replaceSideBTrack: vi.fn(),
}));

const searchMock = vi.mocked(searchApi.searchTracks);
const resolveMock = vi.mocked(resolveApi.resolveTracks);
const recommendMock = vi.mocked(sideBApi.recommendSideB);
const replaceMock = vi.mocked(sideBApi.replaceSideBTrack);
const playedMock = vi.mocked(reportTrackPlayed);
const sharedMock = vi.mocked(reportTapeShared);

const sideATrack = (id: string) =>
  makeTrack({
    track_id: `dz_${id}`,
    title: `Song ${id}`,
    duration_sec: 200,
    playback: { type: "stream", url: `https://cdn.test/${id}.mp3` },
  });

const sideBTrack = (id: string) =>
  makeTrack({
    track_id: `dz_${id}`,
    title: `Song ${id}`,
    duration_sec: 200,
    playback: { type: "preview", url: `https://cdn.test/${id}.mp3` },
  });

const entry = (
  id: string,
  origin: "live" | "catalog",
  language: LanguageCode | null,
): SideBEntry => ({
  track: sideBTrack(id),
  explainability_note: `Because of ${id}.`,
  origin,
  language,
});

type User = ReturnType<typeof userEvent.setup>;

let h: PlayerHarness;

beforeEach(() => {
  window.localStorage.clear();
  h = makeHarness(["1", "2", "3", "4", "5", "9"].map((id) => sideATrack(id)));
  searchMock.mockReset();
  resolveMock.mockReset();
  resolveMock.mockResolvedValue([]);
  recommendMock.mockReset();
  replaceMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(navigator, "share");
});

async function addToSideA(user: User, ...ids: string[]) {
  await selectTab("Side A", user);
  searchMock.mockResolvedValue(ids.map(sideATrack));
  await user.type(screen.getByRole("searchbox", { name: /search songs/i }), "query");
  for (const id of ids) {
    await user.click(await screen.findByRole("button", { name: new RegExp(`add Song ${id} to side a`, "i") }));
  }
}

/** The player resolves a Side B row again, so the harness must answer with its preview version. */
function knowSideB(...ids: string[]) {
  h = makeHarness([...["1", "2"].map(sideATrack), ...ids.map(sideBTrack)]);
}

async function generateSideB(user: User, entries: SideBEntry[]) {
  recommendMock.mockResolvedValue(makeSideBResponse({ side_b_tracks: entries }));
  await selectTab("Side B", user);
  await user.click(screen.getByRole("button", { name: "Generate Side B" }));
  await screen.findByRole("list", { name: "Side B tracklist" });
}

/** Presses a Play button, lets the track resolve and load, and answers that it can play. */
async function startPlaying(user: User, name: string) {
  await user.click(screen.getByRole("button", { name }));
  await act(flush);
  act(() => h.cors.canPlay());
}

const stubClipboard = (ok = true) => {
  const writeText = vi.fn(ok ? async () => undefined : async () => Promise.reject(new Error("denied")));
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  Object.defineProperty(document, "execCommand", { value: vi.fn(() => false), configurable: true });
  return writeText;
};

describe("App: track_played", () => {
  it("reports the main Play on Side A once, with nothing about Side B", async () => {
    const user = userEvent.setup();
    render(<App playerDeps={h.deps} />);
    await addToSideA(user, "1", "2");

    await startPlaying(user, "Play");

    expect(playedMock).toHaveBeenCalledTimes(1);
    expect(playedMock).toHaveBeenCalledWith({
      track_id: "dz_1",
      side: "A",
      origin: null,
      intent: null,
      language: null,
      preview: false,
    });
  });

  it("does not report until the track can play", async () => {
    const user = userEvent.setup();
    render(<App playerDeps={h.deps} />);
    await addToSideA(user, "1");

    await user.click(screen.getByRole("button", { name: "Play" }));
    await act(flush);

    expect(playedMock).not.toHaveBeenCalled();
  });

  it("does not report again when Play resumes after a pause", async () => {
    const user = userEvent.setup();
    render(<App playerDeps={h.deps} />);
    await addToSideA(user, "1");
    await startPlaying(user, "Play");

    await user.click(screen.getByRole("button", { name: "Pause" }));
    await user.click(screen.getByRole("button", { name: "Play" }));
    await user.click(screen.getByRole("button", { name: "Pause" }));
    await user.click(screen.getByRole("button", { name: "Play" }));

    expect(playedMock).toHaveBeenCalledTimes(1);
  });

  it("reports the next track once when one ends, and one more for Next", async () => {
    const user = userEvent.setup();
    render(<App playerDeps={h.deps} />);
    await addToSideA(user, "1", "2", "3");
    await startPlaying(user, "Play");

    act(() => h.cors.finish());
    await act(flush);
    act(() => h.cors.canPlay());
    await user.click(screen.getByRole("button", { name: "Next track" }));
    await act(flush);
    act(() => h.cors.canPlay());

    expect(playedMock.mock.calls.map(([event]) => event.track_id)).toEqual(["dz_1", "dz_2", "dz_3"]);
  });

  it("reports a Side B row Play with its origin, language, intent and preview", async () => {
    knowSideB("3", "4");
    const user = userEvent.setup();
    render(<App playerDeps={h.deps} />);
    await addToSideA(user, "1");
    await selectTab("Side B", user);
    await user.click(screen.getByRole("radio", { name: "Plot Twist" }));
    await generateSideB(user, [entry("3", "live", "es"), entry("4", "catalog", null)]);

    await startPlaying(user, "Play Song 4");
    await user.click(screen.getByRole("button", { name: "Play Song 3" }));
    await act(flush);
    act(() => h.cors.canPlay());

    expect(playedMock.mock.calls.map(([event]) => event)).toEqual([
      {
        track_id: "dz_4",
        side: "B",
        origin: "catalog",
        intent: "PLOT_TWIST",
        language: null,
        preview: true,
      },
      {
        track_id: "dz_3",
        side: "B",
        origin: "live",
        intent: "PLOT_TWIST",
        language: "es",
        preview: true,
      },
    ]);
  });

  it("reports the intent a replacement was made with, not the one of the original Side B", async () => {
    knowSideB("3", "4", "5");
    const user = userEvent.setup();
    render(<App playerDeps={h.deps} />);
    await addToSideA(user, "1");
    await generateSideB(user, [entry("3", "live", "en"), entry("4", "live", "en")]);

    await user.click(screen.getByRole("radio", { name: "Deep Cut Discovery" }));
    replaceMock.mockResolvedValue({
      entry: entry("5", "catalog", "fr"),
      reason: null,
      profile_match: makeSideBResponse().profile_match,
      fallback_reason: "none",
    });
    await user.click(screen.getByRole("button", { name: "Replace Song 4" }));
    await screen.findByRole("button", { name: "Play Song 5" });

    await startPlaying(user, "Play Song 5");
    await user.click(screen.getByRole("button", { name: "Play Song 3" }));
    await act(flush);
    act(() => h.cors.canPlay());

    const [replaced, original] = playedMock.mock.calls.map(([event]) => event);
    expect(replaced).toMatchObject({
      track_id: "dz_5",
      origin: "catalog",
      intent: "DEEP_CUT_DISCOVERY",
      language: "fr",
    });
    expect(original).toMatchObject({ track_id: "dz_3", intent: "SAME_VIBE", language: "en" });
  });
});

describe("App: tape_shared", () => {
  /** A C-90 tape with two Side A tracks, two Side B tracks and Spanish chosen. */
  async function buildTape(user: User) {
    render(<App playerDeps={h.deps} />);
    await user.click(screen.getByRole("radio", { name: /c-90/i }));
    await addToSideA(user, "1", "2");
    await selectTab("Side B", user);
    const details = screen.getByText(/^Languages: /).closest("details")!;
    if (!details.hasAttribute("open")) await user.click(screen.getByText(/^Languages: /));
    await user.click(screen.getByRole("checkbox", { name: languageLabel("es") }));
    await generateSideB(user, [entry("3", "live", "es"), entry("4", "live", "es"), entry("5", "live", "es")]);
  }

  const EXPECTED = { format: "C-90", side_a_count: 2, side_b_count: 3, languages: ["es"] };

  it("reports a copy from the share bar once, with the format, counts and languages", async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard();
    await buildTape(user);
    const copy = screen.getByRole("button", { name: "Copy link" });
    await waitFor(() => expect(copy).toBeEnabled());

    await user.click(copy);

    await waitFor(() => expect(sharedMock).toHaveBeenCalledTimes(1));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(sharedMock).toHaveBeenCalledWith({ method: "copy_bar", ...EXPECTED });
  });

  it("reports a copy from the Share modal as copy_modal", async () => {
    const user = userEvent.setup();
    stubClipboard();
    await buildTape(user);
    const share = await openShare(user);

    await user.click(share.getByRole("button", { name: "Copy link" }));

    await waitFor(() => expect(sharedMock).toHaveBeenCalledTimes(1));
    expect(sharedMock).toHaveBeenCalledWith({ method: "copy_modal", ...EXPECTED });
  });

  it("reports an empty selection as Any language", async () => {
    const user = userEvent.setup();
    stubClipboard();
    render(<App playerDeps={h.deps} />);
    await addToSideA(user, "1");
    const copy = screen.getByRole("button", { name: "Copy link" });
    await waitFor(() => expect(copy).toBeEnabled());

    await user.click(copy);

    await waitFor(() => expect(sharedMock).toHaveBeenCalledTimes(1));
    expect(sharedMock).toHaveBeenCalledWith({
      method: "copy_bar",
      format: "C-60",
      side_a_count: 1,
      side_b_count: 0,
      languages: [],
    });
  });

  it("does not report when the copy fails, in the bar or in the modal", async () => {
    const user = userEvent.setup();
    const writeText = stubClipboard(false);
    await buildTape(user);
    const copy = screen.getByRole("button", { name: "Copy link" });
    await waitFor(() => expect(copy).toBeEnabled());

    await user.click(copy);
    const share = await openShare(user);
    await user.click(share.getByRole("button", { name: "Copy link" }));
    await share.findByText(/couldn't copy/i);

    expect(writeText).toHaveBeenCalledTimes(2);
    expect(sharedMock).not.toHaveBeenCalled();
  });

  it("reports the QR SVG download and a quick link from the Share modal", async () => {
    URL.createObjectURL = vi.fn(() => "blob:qr");
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const user = userEvent.setup();
    await buildTape(user);
    const share = await openShare(user);

    await user.click(share.getByRole("button", { name: "Download QR (SVG)" }));
    expect(sharedMock).toHaveBeenLastCalledWith({ method: "qr_svg", ...EXPECTED });

    // The link opens in a new tab: stop jsdom from following it.
    const whatsapp = share.getByRole("link", { name: "WhatsApp" });
    whatsapp.addEventListener("click", (event) => event.preventDefault());
    await user.click(whatsapp);
    expect(sharedMock).toHaveBeenLastCalledWith({ method: "whatsapp", ...EXPECTED });
    expect(sharedMock).toHaveBeenCalledTimes(2);
  });

  it("reports a native share only once the share sheet finished", async () => {
    const share = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    const user = userEvent.setup();
    await buildTape(user);
    const modal = await openShare(user);

    await user.click(modal.getByRole("button", { name: "Share…" }));

    await waitFor(() => expect(sharedMock).toHaveBeenCalledTimes(1));
    expect(sharedMock).toHaveBeenCalledWith({ method: "native_share", ...EXPECTED });
  });
});
