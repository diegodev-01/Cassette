import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as resolveApi from "./api/resolve";
import * as searchApi from "./api/search";
import { resetTelemetryThrottle } from "./api/telemetry";
import App from "./App";
import { writeStoredTelemetry } from "./storage/telemetryPreference";
import { flush, makeHarness, type PlayerHarness } from "./test/fakeAudio";
import { makeTrack } from "./test/fixtures";
import { clearPrivacySignals, setPrivacySignals } from "./test/privacySignals";

// The setup file mocks the telemetry client. These tests need the real one, to see what is sent.
vi.unmock("./api/telemetry");
vi.mock("./api/search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api/search")>()),
  searchTracks: vi.fn(),
}));
vi.mock("./api/resolve", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api/resolve")>()),
  resolveTracks: vi.fn(),
}));

const searchMock = vi.mocked(searchApi.searchTracks);
const resolveMock = vi.mocked(resolveApi.resolveTracks);

const song = makeTrack({
  track_id: "dz_1",
  title: "Song 1",
  duration_sec: 200,
  playback: { type: "stream", url: "https://cdn.test/1.mp3" },
});

type User = ReturnType<typeof userEvent.setup>;

let h: PlayerHarness;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.localStorage.clear();
  // The test build turns telemetry off. These tests need the real rule.
  vi.stubEnv("MODE", "development");
  resetTelemetryThrottle();
  h = makeHarness([song]);
  searchMock.mockReset();
  searchMock.mockResolvedValue([song]);
  resolveMock.mockReset();
  resolveMock.mockResolvedValue([]);
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ accepted: true }), { status: 202 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  clearPrivacySignals();
  Reflect.deleteProperty(navigator, "clipboard");
});

async function addSong(user: User) {
  await user.type(screen.getByRole("searchbox", { name: /search songs/i }), "query");
  await user.click(await screen.findByRole("button", { name: /add song 1 to side a/i }));
}

/** Plays the track and copies the link from the share bar: one event of each kind. */
async function playAndCopy(user: User) {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
  await user.click(screen.getByRole("button", { name: "Play" }));
  await act(flush);
  act(() => h.cors.canPlay());
  const copy = screen.getByRole("button", { name: "Copy link" });
  await waitFor(() => expect(copy).toBeEnabled());
  await user.click(copy);
}

const telemetryCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/telemetry"));

describe("App: telemetry in the browser", () => {
  it("posts one track_played and one tape_shared while telemetry is on", async () => {
    const user = userEvent.setup();
    render(<App playerDeps={h.deps} />);
    await addSong(user);

    await playAndCopy(user);

    await waitFor(() => expect(telemetryCalls()).toHaveLength(2));
    const bodies = telemetryCalls().map(([, init]) => JSON.parse(init.body));
    expect(bodies).toEqual([
      {
        event: "track_played",
        track_id: "dz_1",
        side: "A",
        origin: null,
        intent: null,
        language: null,
        preview: false,
      },
      { event: "tape_shared", method: "copy_bar", format: "C-60", side_a_count: 1, side_b_count: 0, languages: [] },
    ]);
    for (const [url, init] of telemetryCalls()) {
      expect(String(url)).toMatch(/\/telemetry$/);
      expect(init).toMatchObject({ method: "POST", keepalive: true });
    }
  });

  it("posts nothing after the user turns the switch off", async () => {
    const user = userEvent.setup();
    render(<App playerDeps={h.deps} />);
    await addSong(user);
    await user.click(screen.getByRole("button", { name: "Library" }));
    await user.click(await screen.findByRole("checkbox", { name: "Share anonymous usage data" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await playAndCopy(user);

    expect(await screen.findByText("Copied!")).toBeInTheDocument();
    expect(telemetryCalls()).toEqual([]);
  });

  it("posts nothing when it was turned off in an earlier visit", async () => {
    writeStoredTelemetry(false);
    const user = userEvent.setup();
    render(<App playerDeps={h.deps} />);
    await addSong(user);

    await playAndCopy(user);

    expect(await screen.findByText("Copied!")).toBeInTheDocument();
    expect(telemetryCalls()).toEqual([]);
  });

  it.each([
    ["Global Privacy Control", { gpc: true }],
    ["Do Not Track", { dnt: "1" as const }],
  ])("posts nothing with %s, even with the stored choice on", async (_name, signal) => {
    writeStoredTelemetry(true);
    setPrivacySignals(signal);
    const user = userEvent.setup();
    render(<App playerDeps={h.deps} />);
    await addSong(user);

    await playAndCopy(user);

    expect(await screen.findByText("Copied!")).toBeInTheDocument();
    expect(telemetryCalls()).toEqual([]);
  });
});

describe("App: telemetry never gets in the way", () => {
  it.each([
    ["a request that never answers", () => new Promise<Response>(() => {})],
    ["a request that fails", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a 429", async () => new Response("{}", { status: 429 })],
    [
      "a fetch that throws at once",
      () => {
        throw new TypeError("blocked");
      },
    ],
  ])("plays and copies as usual with %s", async (_name, impl) => {
    fetchMock.mockImplementation(impl);
    const user = userEvent.setup();
    render(<App playerDeps={h.deps} />);
    await addSong(user);

    await playAndCopy(user);

    expect(await screen.findByText("Copied!")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    expect(telemetryCalls()).toHaveLength(2);
    // Nothing in the page tells the user about it.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
