import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as resolveApi from "./api/resolve";
import * as searchApi from "./api/search";
import App from "./App";
import { HARNESS_START_TIME, flush, makeHarness, type PlayerHarness } from "./test/fakeAudio";
import { selectTab, toastRegion } from "./test/console";
import { makeTrack } from "./test/fixtures";
import type { Track } from "./types/track";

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

const track = (id: string, overrides: Partial<Track> = {}) =>
  makeTrack({
    track_id: `dz_${id}`,
    title: `Song ${id}`,
    duration_sec: 200,
    playback: { type: "preview", url: `https://cdn.test/${id}.mp3` },
    ...overrides,
  });

const entry = (id: string, origin: "live" | "catalog" = "live") => ({
  track: track(id),
  explainability_note: `Note ${id}.`,
  origin,
});

const profile = { exact: 1, estimated: 0, ignored: 0, estimated_by: { artist: 0, genre: 0, default: 0 } };

let h: PlayerHarness;
let fetchMock: ReturnType<typeof vi.fn>;
/** What the fake backend answers next, per endpoint. */
let recommendAnswers: string[][];
let replaceAnswers: (string | null)[];

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function stubBackend() {
  fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith("/recommend-side-b/replace")) {
      const id = replaceAnswers.shift();
      return json({
        entry: id ? entry(id) : null,
        reason: id ? null : "no_replacement",
        profile_match: profile,
        fallback_reason: "none",
      });
    }
    const ids = recommendAnswers.shift() ?? [];
    return json({
      side_b_tracks: ids.map((id) => entry(id)),
      reason: null,
      profile_match: profile,
      source_mix: { live: ids.length, catalog: 0 },
      fallback_reason: "none",
    });
  });
  vi.stubGlobal("fetch", fetchMock);
}

const button = (name: string) => screen.getByRole("button", { name });
const sideBList = () => within(screen.getByRole("list", { name: "Side B tracklist" }));
const listTitles = () => sideBList().getAllByRole("listitem").map((li) => within(li).getAllByText(/^Song /)[0].textContent);

beforeEach(() => {
  // The API stamps tracks with `Date.now()`, and the engine reads the harness clock: align them.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(HARNESS_START_TIME);
  h = makeHarness(["3", "6", "7", "20", "21", "22", "30"].map((id) => track(id)));
  searchMock.mockReset();
  resolveMock.mockReset();
  resolveMock.mockResolvedValue([]);
  recommendAnswers = [];
  replaceAnswers = [];
  stubBackend();
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openTapeWithSideB(user: ReturnType<typeof userEvent.setup>, ids: string[]) {
  render(<App playerDeps={h.deps} />);
  searchMock.mockResolvedValue([track("1", { title: "Around the World" })]);
  await user.type(screen.getByRole("searchbox", { name: /search songs/i }), "query");
  await user.click(await screen.findByRole("button", { name: /add around the world to side a/i }));
  recommendAnswers.push(ids);
  await selectTab("Side B", user);
  await user.click(button("Generate Side B"));
  await screen.findByRole("list", { name: "Side B tracklist" });
}

describe("App: Side B playback", () => {
  it("plays a Side B row inside the click, because the API stamped its URL", async () => {
    const user = userEvent.setup();
    await openTapeWithSideB(user, ["3", "6", "7"]);

    fireEvent.click(button("Play Song 6"));

    expect(h.cors.playCalls).toBe(1);
    expect(h.cors.src).toBe("https://cdn.test/6.mp3");
    expect(h.resolve).not.toHaveBeenCalled();
    act(() => h.cors.canPlay());
    expect(sideBList().getByText("Playing")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Player" })).toHaveTextContent("Track 2 of 3");
  });

  it("resolves first when the stamp is older than 10 minutes", async () => {
    const user = userEvent.setup();
    await openTapeWithSideB(user, ["3", "6"]);
    h.clock.value += 10 * 60 * 1000 + 1;

    fireEvent.click(button("Play Song 3"));

    expect(h.cors).toBeUndefined();
    expect(h.resolve).toHaveBeenCalledWith(["dz_3"]);
    await act(flush);
    expect(h.cors.playCalls).toBe(1);
  });

  it("flips and plays the Side B queue in the main player after a regenerate", async () => {
    const user = userEvent.setup();
    await openTapeWithSideB(user, ["3", "6"]);
    recommendAnswers.push(["20", "21", "22"]);

    await user.click(button("Regenerate Side B"));
    await waitFor(() => expect(listTitles()).toEqual(["Song 20", "Song 21", "Song 22"]));
    const [, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    expect(JSON.parse(init.body as string).exclude_track_ids).toEqual(["dz_3", "dz_6"]);

    await user.click(button("Flip to Side B"));
    await user.click(button("Play"));
    expect(h.cors.src).toBe("https://cdn.test/20.mp3");
    act(() => h.cors.canPlay());
    await user.click(button("Next track"));
    expect(h.cors.src).toBe("https://cdn.test/21.mp3");
  });

  it("flips and plays the Side B queue in the main player after a single replace", async () => {
    const user = userEvent.setup();
    await openTapeWithSideB(user, ["3", "6", "7"]);
    replaceAnswers.push("30");

    await user.click(button("Replace Song 6"));
    await waitFor(() => expect(listTitles()).toEqual(["Song 3", "Song 30", "Song 7"]));
    await user.click(button("Flip to Side B"));
    await user.click(button("Play"));
    act(() => h.cors.canPlay());
    await user.click(button("Next track"));

    expect(h.cors.src).toBe("https://cdn.test/30.mp3");
    const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    expect(url).toMatch(/\/recommend-side-b\/replace$/);
    expect(JSON.parse(init.body as string)).toMatchObject({ replace_index: 1, exclude_track_ids: [] });
  });

  it("stops Side B and says so when it is regenerated while playing", async () => {
    const user = userEvent.setup();
    await openTapeWithSideB(user, ["3", "6"]);
    await user.click(button("Play Song 6"));
    act(() => h.cors.canPlay());
    recommendAnswers.push(["20", "21"]);

    await user.click(button("Regenerate Side B"));

    await waitFor(() => expect(listTitles()).toEqual(["Song 20", "Song 21"]));
    // Inside the app, player notices go to the one toast region.
    expect(toastRegion()).toHaveTextContent("Side B was regenerated.");
    expect(h.cors.paused).toBe(true);
    expect(screen.getByRole("region", { name: "Player" })).toHaveTextContent("Track 1 of 2");
    expect(sideBList().queryByText("Playing")).not.toBeInTheDocument();
  });
});
