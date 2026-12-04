import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as resolveApi from "./api/resolve";
import * as searchApi from "./api/search";
import App from "./App";
import { DEFAULT_TAPE_DESIGN } from "./domain/design";
import { openMixtapeDB } from "./storage/db";
import { deleteTape, listTapes, loadTape, saveTape } from "./storage/tapes";
import { openLibrary, selectStudioSection, selectTab } from "./test/console";
import { TAPE_UUID, makeMixtape, makeTrack } from "./test/fixtures";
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

const SECOND_UUID = "22222222-2222-4222-8222-222222222222";

const track = (id: string, title = `Song ${id}`, duration_sec = 200) =>
  makeTrack({ track_id: `dz_${id}`, title, duration_sec });

const sideA = () => within(screen.getByRole("list", { name: /side a tracklist/i }));
// The saved tapes list lives in the Library drawer: these open it first.
const findSavedList = async (user?: ReturnType<typeof userEvent.setup>) => {
  await openLibrary(user);
  return within(await screen.findByRole("list", { name: /saved tapes list/i }));
};
const findSideA = async () =>
  within(await screen.findByRole("list", { name: /side a tracklist/i }));
const savedList = () => within(screen.getByRole("list", { name: /saved tapes list/i }));

/** Seeds IndexedDB the way an earlier session would have. */
async function seedTape(
  overrides: Parameters<typeof makeMixtape>[0] = {},
  tracks: Track[] = [track("1"), track("2")],
) {
  const tape = makeMixtape(overrides);
  await saveTape(tape, tracks);
  return tape;
}

async function addToSideA(user: ReturnType<typeof userEvent.setup>, results: Track[]) {
  await selectTab("Side A", user);
  searchMock.mockResolvedValue(results);
  await user.type(screen.getByRole("searchbox", { name: /search songs/i }), "query");
  for (const result of results) {
    await user.click(
      await screen.findByRole("button", { name: new RegExp(`add ${result.title} to side a`, "i") }),
    );
  }
}

/** Opens the Library drawer and presses a button in it. Loading closes the drawer again. */
async function clickInLibrary(user: ReturnType<typeof userEvent.setup>, name: string | RegExp) {
  const library = await openLibrary(user);
  await user.click(await library.findByRole("button", { name }));
}

function setOnline(online: boolean) {
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(online);
}

beforeEach(() => {
  searchMock.mockReset();
  resolveMock.mockReset();
  resolveMock.mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("App: saving tapes", () => {
  it("starts with no saved tapes and Save disabled while Side A is empty", async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(await (await openLibrary(user)).findByText(/no saved tapes yet/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save tape" })).toBeDisabled();
    expect(screen.getByText(/add a track to side a to save the tape/i)).toBeInTheDocument();
  });

  it("saves the tape and lists it with title, format, track counts and date", async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(await (await openLibrary(user)).findByText(/no saved tapes yet/i)).toBeInTheDocument();

    await addToSideA(user, [track("1", "Around the World"), track("2", "Digital Love")]);
    await user.click(screen.getByRole("radio", { name: /c-90/i }));
    await selectTab("Studio", user);
    await selectStudioSection("Text", user);
    await user.type(screen.getByRole("textbox", { name: "J-Card title" }), "Road trip");
    await user.click(screen.getByRole("button", { name: "Save tape" }));

    expect(await screen.findByText("Tape saved on this device.")).toBeInTheDocument();
    const row = (await screen.findByText("Road trip", { selector: "p" })).closest("li")!;
    expect(within(row).getByText(/C-90 · Side A: 2 tracks · No Side B/)).toBeInTheDocument();
    expect(within(row).getByText(new RegExp(String(new Date().getFullYear())))).toBeInTheDocument();
    expect(within(row).getByText("(open)")).toBeInTheDocument();
  });

  it("lists an untitled tape as 'Untitled tape'", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Solo")]);
    await user.click(screen.getByRole("button", { name: "Save tape" }));

    const list = await findSavedList(user);
    expect(await list.findByText("Untitled tape", { selector: "p" })).toBeInTheDocument();
    expect(list.getByText(/Side A: 1 track ·/)).toBeInTheDocument();
  });

  it("stores only metadata: no playback URL reaches IndexedDB", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Solo")]);
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("Tape saved on this device.");

    const { tapes } = await listTapes();
    const loaded = await loadTape(tapes[0].id);
    expect(loaded?.tracks[0]).toMatchObject({ track_id: "dz_1", title: "Solo" });
    expect(JSON.stringify(loaded)).not.toContain("cdnt-preview");
    expect(loaded?.tracks[0]).not.toHaveProperty("playback");
  });

  it("saving again updates the same tape instead of creating another", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "One")]);
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("Tape saved on this device.");
    const [first] = (await listTapes()).tapes;

    await selectTab("Studio", user);
    await selectStudioSection("Text", user);
    await user.type(screen.getByRole("textbox", { name: "J-Card title" }), "Renamed");
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await (await findSavedList(user)).findByText("Renamed", { selector: "p" });

    const { tapes } = await listTapes();
    expect(tapes).toHaveLength(1);
    expect(tapes[0].id).toBe(first.id);
    expect(tapes[0].created_at).toBe(first.created_at);
    expect(tapes[0].design.j_card.title).toBe("Renamed");
  });

  it("shows a neutral message when the browser has no IndexedDB", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Solo")]);

    // Said once in the toast region: the Library drawer is where it would otherwise be hidden.
    expect(await screen.findByText(/saved tapes aren't available on this device/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save tape" })).toBeDisabled();
    vi.unstubAllGlobals();
  });
});

describe("App: loading tapes", () => {
  it("restores format, Side A and design, and refreshes playback while online", async () => {
    const tape = await seedTape({
      format: "C-90",
      design: { ...DEFAULT_TAPE_DESIGN, shell: "neon", j_card: { ...DEFAULT_TAPE_DESIGN.j_card, title: "Night drive" } },
    });
    resolveMock.mockResolvedValue([track("1"), track("2")]);
    const user = userEvent.setup();
    render(<App />);

    await clickInLibrary(user, "Load Night drive");

    expect(await screen.findByText("Tape loaded.")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /c-90/i })).toBeChecked();
    expect(sideA().getByText("Song 1", { selector: "p" })).toBeInTheDocument();
    expect(sideA().getByText("Song 2", { selector: "p" })).toBeInTheDocument();
    await selectTab("Studio", user);
    expect(screen.getByRole("radio", { name: /neon/i })).toBeChecked();
    await selectStudioSection("Text", user);
    expect(screen.getByRole("textbox", { name: "J-Card title" })).toHaveValue("Night drive");
    await selectTab("Side A", user);
    expect(sideA().queryByText("Unavailable")).not.toBeInTheDocument();
    expect(resolveMock).toHaveBeenCalledTimes(1);
    expect(resolveMock.mock.calls[0][0]).toEqual(["dz_1", "dz_2"]);
    const saved = await findSavedList(user);
    expect(within(saved.getByText("Night drive", { selector: "p" }).closest("li")!).getByText("(open)")).toBeInTheDocument();
    expect(tape.id).toBe(TAPE_UUID);
  });

  it("shows Side A at once from metadata, marked unavailable until playback is refreshed", async () => {
    await seedTape();
    let finish!: (tracks: Track[]) => void;
    resolveMock.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const user = userEvent.setup();
    render(<App />);

    await clickInLibrary(user, /^load/i);

    expect(await (await findSideA()).findByText("Song 1", { selector: "p" })).toBeInTheDocument();
    expect(sideA().getAllByText("Unavailable")).toHaveLength(2);
    expect(screen.getByText(/refreshing track links/i)).toBeInTheDocument();

    finish([track("1"), track("2")]);
    await waitFor(() => expect(sideA().queryByText("Unavailable")).not.toBeInTheDocument());
  });

  it("keeps tracks that cannot be resolved on the tape, marked unavailable", async () => {
    await seedTape();
    resolveMock.mockResolvedValue([track("1")]);
    const user = userEvent.setup();
    render(<App />);

    await clickInLibrary(user, /^load/i);

    expect(await screen.findByText(/1 track couldn't be refreshed and is marked unavailable/i)).toBeInTheDocument();
    expect(sideA().getByText("Song 2", { selector: "p" })).toBeInTheDocument();
    const rows = sideA().getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).queryByText("Unavailable")).not.toBeInTheDocument();
    expect(within(rows[1]).getByText("Unavailable")).toBeInTheDocument();
  });

  it("shows a neutral message and keeps every track when the backend is down", async () => {
    await seedTape();
    resolveMock.mockResolvedValue([]);
    const user = userEvent.setup();
    render(<App />);

    await clickInLibrary(user, /^load/i);

    expect(await screen.findByText(/2 tracks couldn't be refreshed and are marked unavailable/i)).toBeInTheDocument();
    expect(sideA().getAllByText("Unavailable")).toHaveLength(2);
    expect(sideA().getByText("Song 1", { selector: "p" })).toBeInTheDocument();
  });

  it("offline: loads from metadata without calling the backend, and flags playback unavailable", async () => {
    await seedTape();
    setOnline(false);
    const user = userEvent.setup();
    render(<App />);

    await clickInLibrary(user, /^load/i);

    expect(await screen.findByText(/you're offline/i)).toBeInTheDocument();
    expect(sideA().getByText("Song 1", { selector: "p" })).toBeInTheDocument();
    expect(sideA().getAllByText("Unavailable")).toHaveLength(2);
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("fills in a track that has no cached metadata through the resolve call", async () => {
    await seedTape({ side_a: [{ track_id: "dz_1" }, { track_id: "dz_7" }] }, [track("1")]);
    resolveMock.mockResolvedValue([track("1"), track("7", "Found online")]);
    const user = userEvent.setup();
    render(<App />);

    await clickInLibrary(user, /^load/i);

    expect(await (await findSideA()).findByText("Found online", { selector: "p" })).toBeInTheDocument();
    expect(resolveMock.mock.calls[0][0]).toEqual(["dz_1", "dz_7"]);
  });

  it("offline, a track with no cached metadata stays as an unavailable placeholder", async () => {
    await seedTape({ side_a: [{ track_id: "dz_1" }, { track_id: "dz_7" }] }, [track("1")]);
    setOnline(false);
    const user = userEvent.setup();
    render(<App />);

    await clickInLibrary(user, /^load/i);

    expect(await (await findSideA()).findByText("Unavailable track", { selector: "p" })).toBeInTheDocument();
    expect(sideA().getByText("dz_7")).toBeInTheDocument();
    expect(sideA().getAllByText("Unavailable")).toHaveLength(2);
  });

  it("a placeholder keeps its slot when the tape is saved again", async () => {
    await seedTape({ side_a: [{ track_id: "dz_1" }, { track_id: "dz_7" }] }, [track("1")]);
    setOnline(false);
    const user = userEvent.setup();
    render(<App />);
    await clickInLibrary(user, /^load/i);
    await (await findSideA()).findByText("Unavailable track", { selector: "p" });

    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("Tape saved on this device.");

    const loaded = await loadTape(TAPE_UUID);
    expect(loaded?.tape.side_a.map((e) => e.track_id)).toEqual(["dz_1", "dz_7"]);
    expect(loaded?.tracks.map((t) => t.track_id)).toEqual(["dz_1"]);
  });

  it("restores Side B and keeps its notes through load and save", async () => {
    await seedTape(
      { side_b: [{ track_id: "dz_3", explainability_note: "Similar mood to your Side A.", origin: "catalog" }] },
      [track("1"), track("2"), track("3")],
    );
    setOnline(false);
    const user = userEvent.setup();
    render(<App />);

    expect(await (await openLibrary(user)).findByText(/Side B: 1 track/)).toBeInTheDocument();
    await clickInLibrary(user, /^load/i);
    await screen.findByText(/you're offline/i);
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("Tape saved on this device.");

    const loaded = await loadTape(TAPE_UUID);
    expect(loaded?.tape.side_b).toEqual([
      { track_id: "dz_3", explainability_note: "Similar mood to your Side A.", origin: "catalog" },
    ]);
    expect(loaded?.tracks.map((t) => t.track_id).sort()).toEqual(["dz_1", "dz_2", "dz_3"]);
  });

  it("does not let a slow refresh of an earlier tape overwrite the one loaded after it", async () => {
    await seedTape({ id: TAPE_UUID, side_a: [{ track_id: "dz_1" }] }, [track("1")]);
    await seedTape(
      { id: SECOND_UUID, updated_at: "2024-02-01T00:00:00.000Z", side_a: [{ track_id: "dz_2" }] },
      [track("2")],
    );
    let finishFirst!: (tracks: Track[]) => void;
    resolveMock
      .mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)))
      .mockResolvedValueOnce([track("2")]);
    const user = userEvent.setup();
    render(<App />);

    const loadNth = async (index: number) => {
      const library = await openLibrary(user);
      await user.click((await library.findAllByRole("button", { name: /^load/i }))[index]);
    };
    await loadNth(1); // older tape (dz_1)
    await (await findSideA()).findByText("Song 1", { selector: "p" });
    await loadNth(0); // newer tape (dz_2)
    await (await findSideA()).findByText("Song 2", { selector: "p" });
    finishFirst([track("1")]);

    await waitFor(() => expect(sideA().queryByText("Unavailable")).not.toBeInTheDocument());
    expect(sideA().queryByText("Song 1", { selector: "p" })).not.toBeInTheDocument();
  });

  it("skips an unreadable saved tape and tells the user", async () => {
    await seedTape({ id: SECOND_UUID }, [track("1")]);
    const db = await openMixtapeDB();
    await db.put("tapes", { id: TAPE_UUID, schema_version: 99 } as never);
    db.close();
    const user = userEvent.setup();
    render(<App />);
    const library = await openLibrary(user);

    expect(await library.findByText(/1 saved tape couldn't be read and was skipped/i)).toBeInTheDocument();
    expect(library.getAllByRole("button", { name: /^load/i })).toHaveLength(1);
  });

  it("says so when the tape disappeared before it was loaded", async () => {
    await seedTape();
    const user = userEvent.setup();
    render(<App />);
    const load = await (await openLibrary(user)).findByRole("button", { name: /^load/i });
    await deleteTape(TAPE_UUID);

    await user.click(load);

    expect(await screen.findByText("That tape can't be opened.")).toBeInTheDocument();
    expect(screen.getByText(/side a is empty/i)).toBeInTheDocument();
  });
});

describe("App: deleting tapes", () => {
  it("keeps the tape when the confirm dialog is cancelled", async () => {
    await seedTape();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    render(<App />);

    await clickInLibrary(user, /^delete/i);

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(savedList().getByText("Untitled tape", { selector: "p" })).toBeInTheDocument();
    expect((await listTapes()).tapes).toHaveLength(1);
  });

  it("deletes the tape after confirmation", async () => {
    await seedTape();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(<App />);

    await clickInLibrary(user, /^delete/i);

    expect(await screen.findByText("Tape deleted.")).toBeInTheDocument();
    expect(await screen.findByText(/no saved tapes yet/i)).toBeInTheDocument();
    expect((await listTapes()).tapes).toEqual([]);
  });

  it("after deleting the open tape, saving creates a new one", async () => {
    await seedTape();
    resolveMock.mockResolvedValue([track("1"), track("2")]);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(<App />);
    await clickInLibrary(user, /^load/i);
    await screen.findByText("Tape loaded.");

    await clickInLibrary(user, /^delete/i);
    await screen.findByText(/no saved tapes yet/i);
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("Tape saved on this device.");

    const { tapes } = await listTapes();
    expect(tapes).toHaveLength(1);
    expect(tapes[0].id).not.toBe(TAPE_UUID);
  });
});
