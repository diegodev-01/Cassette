import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as resolveApi from "./api/resolve";
import * as searchApi from "./api/search";
import * as sideBApi from "./api/sideB";
import App from "./App";
import { openMixtapeDB } from "./storage/db";
import { listTapes, loadTape, saveTape } from "./storage/tapes";
import { openLibrary, selectTab } from "./test/console";
import { TAPE_UUID, makeMixtape, makeProfileMatch, makeSideBResponse, makeTrack } from "./test/fixtures";
import type { SideBEntry } from "./types/sideB";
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
  replaceSideBTrack: vi.fn(),
}));

const searchMock = vi.mocked(searchApi.searchTracks);
const resolveMock = vi.mocked(resolveApi.resolveTracks);
const recommendMock = vi.mocked(sideBApi.recommendSideB);
const replaceMock = vi.mocked(sideBApi.replaceSideBTrack);

const track = (id: string, title = `Song ${id}`, duration_sec = 200) =>
  makeTrack({ track_id: `dz_${id}`, title, duration_sec });

const sideBEntry = (id: string, note: string, duration_sec = 200): SideBEntry => ({
  track: track(id, `Song ${id}`, duration_sec),
  explainability_note: note,
  origin: "catalog",
});

const sideBList = () => within(screen.getByRole("list", { name: "Side B tracklist" }));

/** Opens the Library drawer and loads the first saved tape. Loading closes the drawer. */
async function loadFirstTape(user: ReturnType<typeof userEvent.setup>) {
  const library = await openLibrary(user);
  await user.click(await library.findByRole("button", { name: /^load/i }));
}

async function addToSideA(user: ReturnType<typeof userEvent.setup>, results: Track[]) {
  searchMock.mockResolvedValue(results);
  await user.type(screen.getByRole("searchbox", { name: /search songs/i }), "query");
  for (const result of results) {
    await user.click(
      await screen.findByRole("button", { name: new RegExp(`add ${result.title} to side a`, "i") }),
    );
  }
}

beforeEach(() => {
  vi.restoreAllMocks();
  searchMock.mockReset();
  resolveMock.mockReset();
  resolveMock.mockResolvedValue([]);
  recommendMock.mockReset();
  replaceMock.mockReset();
});

describe("App: Side B", () => {
  it("generates a Side B for Side A, with the capacity of the chosen format", async () => {
    recommendMock.mockResolvedValue(makeSideBResponse({
      side_b_tracks: [sideBEntry("8", "Similar mood to your Side A.")],
      reason: null,
      profile_match: makeProfileMatch(),
    }));
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Around the World")]);
    await user.click(screen.getByRole("radio", { name: /c-90/i }));
    await selectTab("Side B", user);
    await user.click(screen.getByRole("radio", { name: "Plot Twist" }));

    await user.click(screen.getByRole("button", { name: "Generate Side B" }));

    expect(await screen.findByRole("list", { name: "Side B tracklist" })).toBeInTheDocument();
    expect(sideBList().getByText("Similar mood to your Side A.")).toBeInTheDocument();
    const [body] = recommendMock.mock.calls[0];
    expect(body).toMatchObject({ intent: "PLOT_TWIST", max_side_sec: 2700 });
    expect(body.side_a_tracks.map((t) => t.track_id)).toEqual(["dz_1"]);
  });

  it("blocks a smaller format that Side B no longer fits, even if Side A does", async () => {
    recommendMock.mockResolvedValue(makeSideBResponse({
      side_b_tracks: [sideBEntry("8", "Long one.", 2400)],
      reason: null,
      profile_match: makeProfileMatch(),
    }));
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Short", 300)]);
    await user.click(screen.getByRole("radio", { name: /c-90/i }));
    await selectTab("Side B", user);
    await user.click(screen.getByRole("button", { name: "Generate Side B" }));
    await screen.findByRole("list", { name: "Side B tracklist" });

    await selectTab("Side A", user);
    const c60 = screen.getByRole("radio", { name: /c-60/i });
    expect(c60).toBeDisabled();
    expect(c60).toHaveAccessibleDescription("Side B is 40:00, over the 30:00 limit");
    await user.click(c60);
    expect(screen.getByRole("radio", { name: /c-90/i })).toBeChecked();

    // Clearing Side B lifts the block.
    await selectTab("Side B", user);
    await user.click(screen.getByRole("button", { name: "Clear Side B" }));
    await selectTab("Side A", user);
    expect(screen.getByRole("radio", { name: /c-60/i })).toBeEnabled();
    await user.click(screen.getByRole("radio", { name: /c-60/i }));
    expect(screen.getByRole("radio", { name: /c-60/i })).toBeChecked();
  });

  it("saves the tape with its Side B and notes, and loads them back", async () => {
    recommendMock.mockResolvedValue(makeSideBResponse({
      side_b_tracks: [
        sideBEntry("8", "Similar mood to your Side A."),
        sideBEntry("9", "Flips the mood from valence 0.8 to 0.2."),
      ],
      reason: null,
      profile_match: makeProfileMatch(),
    }));
    const user = userEvent.setup();
    const first = render(<App />);
    await addToSideA(user, [track("1", "Around the World")]);
    await selectTab("Side B", user);
    await user.click(screen.getByRole("button", { name: "Generate Side B" }));
    await screen.findByRole("list", { name: "Side B tracklist" });
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("Tape saved on this device.");

    // What is stored: references and notes, no track data and no URLs.
    const { tapes } = await listTapes();
    expect(tapes[0].side_b).toEqual([
      { track_id: "dz_8", explainability_note: "Similar mood to your Side A.", origin: "catalog" },
      { track_id: "dz_9", explainability_note: "Flips the mood from valence 0.8 to 0.2.", origin: "catalog" },
    ]);
    const stored = await loadTape(tapes[0].id);
    expect(stored?.tracks.map((t) => t.track_id).sort()).toEqual(["dz_1", "dz_8", "dz_9"]);
    expect(JSON.stringify(stored)).not.toContain("cdnt-preview");

    // A new session.
    first.unmount();
    resolveMock.mockResolvedValue([track("1", "Around the World"), track("8"), track("9")]);
    render(<App />);
    await selectTab("Side B", user);
    expect(screen.queryByRole("list", { name: "Side B tracklist" })).not.toBeInTheDocument();
    await loadFirstTape(user);

    expect(await screen.findByRole("list", { name: "Side B tracklist" })).toBeInTheDocument();
    expect(sideBList().getByText("Song 8")).toBeInTheDocument();
    expect(sideBList().getByText("Similar mood to your Side A.")).toBeInTheDocument();
    expect(sideBList().getByText("Flips the mood from valence 0.8 to 0.2.")).toBeInTheDocument();
    expect(resolveMock.mock.calls[0][0]).toEqual(["dz_1", "dz_8", "dz_9"]);
    expect(await screen.findByText("Tape loaded.")).toBeInTheDocument();
    expect(sideBList().queryByText("Unavailable")).not.toBeInTheDocument();
  });

  it("keeps live and catalog picks through save and load, and shows the pill on the loaded tape", async () => {
    recommendMock.mockResolvedValue(makeSideBResponse({
      side_b_tracks: [
        { ...sideBEntry("8", "More from Daft Punk."), origin: "live" },
        sideBEntry("9", "Similar mood to your Side A."),
      ],
      reason: null,
      profile_match: makeProfileMatch(),
    }));
    const user = userEvent.setup();
    const first = render(<App />);
    await addToSideA(user, [track("1", "Around the World")]);
    await selectTab("Side B", user);
    await user.click(screen.getByRole("button", { name: "Generate Side B" }));
    await screen.findByRole("list", { name: "Side B tracklist" });
    expect(sideBList().getAllByText("Catalog pick")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("Tape saved on this device.");

    const { tapes } = await listTapes();
    expect(tapes[0].side_b.map((e) => [e.track_id, e.origin])).toEqual([
      ["dz_8", "live"],
      ["dz_9", "catalog"],
    ]);

    first.unmount();
    resolveMock.mockResolvedValue([track("1", "Around the World"), track("8"), track("9")]);
    render(<App />);
    await loadFirstTape(user);
    await selectTab("Side B", user);
    await screen.findByText("Tape loaded.");

    const [live, catalog] = sideBList().getAllByRole("listitem");
    expect(within(live).queryByText("Catalog pick")).not.toBeInTheDocument();
    expect(within(catalog).getByText("Catalog pick")).toBeInTheDocument();
  });

  it("loads a tape saved with the legacy discovery origin as a live pick, with no pill", async () => {
    await saveTape(makeMixtape(), [track("1"), track("2")]);
    const db = await openMixtapeDB();
    await db.put("tapes", {
      ...makeMixtape(),
      side_b: [{ track_id: "dz_3", explainability_note: "Fresh pick: more.", origin: "discovery" }],
    } as never);
    db.close();
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    const user = userEvent.setup();
    render(<App />);

    await loadFirstTape(user);
    await selectTab("Side B", user);

    expect(await screen.findByRole("list", { name: "Side B tracklist" })).toBeInTheDocument();
    expect(sideBList().getByText("Fresh pick: more.")).toBeInTheDocument();
    expect(sideBList().queryByText("Catalog pick")).not.toBeInTheDocument();
  });

  it("loads a saved tape from before origin existed, as a catalog pick", async () => {
    await saveTape(makeMixtape(), [track("1"), track("2")]);
    // The record as an older version wrote it: no `origin` on the Side B entry.
    const db = await openMixtapeDB();
    await db.put("tapes", {
      ...makeMixtape(),
      side_b: [{ track_id: "dz_3", explainability_note: "Deep cut note." }],
    } as never);
    db.close();
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    const user = userEvent.setup();
    render(<App />);

    await loadFirstTape(user);
    await selectTab("Side B", user);

    expect(await screen.findByRole("list", { name: "Side B tracklist" })).toBeInTheDocument();
    expect(sideBList().getByText("Deep cut note.")).toBeInTheDocument();
    expect(sideBList().getByText("Catalog pick")).toBeInTheDocument();
  });

  it("loads a tape without Side B as a tape without Side B", async () => {
    await saveTape(makeMixtape(), [track("1"), track("2")]);
    recommendMock.mockResolvedValue(makeSideBResponse({
      side_b_tracks: [sideBEntry("8", "note")],
      reason: null,
      profile_match: makeProfileMatch(),
    }));
    // The tape on screen has unsaved changes, so loading asks first.
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("5", "Temp")]);
    await selectTab("Side B", user);
    await user.click(screen.getByRole("button", { name: "Generate Side B" }));
    await screen.findByRole("list", { name: "Side B tracklist" });

    await loadFirstTape(user);
    await selectTab("Side B", user);

    await screen.findByText(/2 tracks couldn't be refreshed/i);
    expect(screen.queryByRole("list", { name: "Side B tracklist" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clear Side B" })).not.toBeInTheDocument();
  });

  it("marks restored Side B tracks as unavailable offline, and still shows their notes", async () => {
    await saveTape(
      makeMixtape({
        id: TAPE_UUID,
        side_b: [{ track_id: "dz_3", explainability_note: "Deep cut note.", origin: "catalog" }],
      }),
      [track("1"), track("2"), track("3")],
    );
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    const user = userEvent.setup();
    render(<App />);

    await loadFirstTape(user);
    await selectTab("Side B", user);

    expect(await screen.findByRole("list", { name: "Side B tracklist" })).toBeInTheDocument();
    expect(sideBList().getByText("Deep cut note.")).toBeInTheDocument();
    expect(sideBList().getByText("Unavailable")).toBeInTheDocument();
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("counts a replaced Side B track as an unsaved change, and saves the new track", async () => {
    recommendMock.mockResolvedValue(
      makeSideBResponse({ side_b_tracks: [sideBEntry("8", "First."), sideBEntry("9", "Second.")] }),
    );
    replaceMock.mockResolvedValue({
      entry: { ...sideBEntry("20", "Swapped in."), origin: "live" },
      reason: null,
      profile_match: makeProfileMatch(),
      fallback_reason: "none",
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Around the World")]);
    await selectTab("Side B", user);
    await user.click(screen.getByRole("button", { name: "Generate Side B" }));
    await screen.findByRole("list", { name: "Side B tracklist" });
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("Tape saved on this device.");
    expect(confirm).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Replace Song 9" }));
    await within(screen.getByRole("list", { name: "Side B tracklist" })).findByText("Song 20");

    // Unsaved now: starting a new tape asks first.
    await user.click(screen.getByRole("button", { name: "New tape" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(sideBList().getByText("Swapped in.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await waitFor(async () => {
      const { tapes } = await listTapes();
      expect(tapes.some((tape) => tape.side_b.map((e) => e.track_id).join() === "dz_8,dz_20")).toBe(true);
    });
  });
});
