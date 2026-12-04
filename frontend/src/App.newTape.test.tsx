import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as resolveApi from "./api/resolve";
import * as searchApi from "./api/search";
import * as sideBApi from "./api/sideB";
import App from "./App";
import { saveTape } from "./storage/tapes";
import { makeMixtape, makeProfileMatch, makeSideBResponse, makeTrack } from "./test/fixtures";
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
const recommendMock = vi.mocked(sideBApi.recommendSideB);

const track = (id: string, title = `Song ${id}`, duration_sec = 200) =>
  makeTrack({ track_id: `dz_${id}`, title, duration_sec });

const sideA = () => within(screen.getByRole("list", { name: /side a tracklist/i }));
const STALE = "Side A changed since Side B was generated — regenerate?";

async function addToSideA(user: ReturnType<typeof userEvent.setup>, results: Track[]) {
  searchMock.mockResolvedValue(results);
  const box = screen.getByRole("searchbox", { name: /search songs/i });
  await user.clear(box);
  await user.type(box, "query");
  for (const result of results) {
    await user.click(
      await screen.findByRole("button", { name: new RegExp(`add ${result.title} to side a`, "i") }),
    );
  }
}

async function generateSideB(user: ReturnType<typeof userEvent.setup>, ids: string[]) {
  recommendMock.mockResolvedValue(makeSideBResponse({
    side_b_tracks: ids.map((id) => ({ track: track(id), explainability_note: `note ${id}`, origin: "catalog" })),
    reason: null,
    profile_match: makeProfileMatch(),
  }));
  await user.click(screen.getByRole("button", { name: "Generate Side B" }));
  await screen.findByRole("list", { name: "Side B tracklist" });
}

beforeEach(() => {
  searchMock.mockReset();
  resolveMock.mockReset();
  resolveMock.mockResolvedValue([]);
  recommendMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("App: New tape", () => {
  it("resets tracks, Side B, design, format and the open tape without asking after a save", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Around the World")]);
    await generateSideB(user, ["8"]);
    await user.click(screen.getByRole("radio", { name: /c-90/i }));
    await user.click(screen.getByRole("radio", { name: /neon/i }));
    await user.type(screen.getByRole("textbox", { name: "J-Card title" }), "Road trip");
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("(open)");

    await user.click(screen.getByRole("button", { name: "New tape" }));

    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByRole("list", { name: /side a tracklist/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Side B tracklist" })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /c-60/i })).toBeChecked();
    expect(screen.getByRole("radio", { name: /clear/i })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "J-Card title" })).toHaveValue("");
    expect(screen.queryByText("(open)")).not.toBeInTheDocument();
    expect(screen.getByText("Road trip", { selector: "p" })).toBeInTheDocument(); // still saved
  });

  it("saves the next tape as a new one, not over the previous", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "One")]);
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("(open)");

    await user.click(screen.getByRole("button", { name: "New tape" }));
    await addToSideA(user, [track("2", "Two")]);
    await user.click(screen.getByRole("button", { name: "Save tape" }));

    await waitFor(() =>
      expect(within(screen.getByRole("list", { name: /saved tapes list/i })).getAllByRole("listitem")).toHaveLength(2),
    );
  });

  it("asks first when there are unsaved changes, and keeps the tape on Cancel", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Around the World")]);

    await user.click(screen.getByRole("button", { name: "New tape" }));

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(sideA().getByText("Around the World", { selector: "p" })).toBeInTheDocument();
  });

  it("resets after the user confirms", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Around the World")]);

    await user.click(screen.getByRole("button", { name: "New tape" }));

    expect(screen.queryByRole("list", { name: /side a tracklist/i })).not.toBeInTheDocument();
    expect(screen.getByText("Started a new tape.")).toBeInTheDocument();
  });

  it("does not ask on a blank tape", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("button", { name: "New tape" }));
    expect(confirm).not.toHaveBeenCalled();
  });

  it("treats a design-only edit as unsaved", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("radio", { name: /neon/i }));
    await user.click(screen.getByRole("button", { name: "New tape" }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("does not ask right after loading a tape, and asks again once it is edited", async () => {
    await saveTape(makeMixtape(), [track("1"), track("2")]);
    resolveMock.mockResolvedValue([track("1"), track("2")]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: /^load/i }));
    await screen.findByText("Tape loaded.");

    await user.click(screen.getByRole("button", { name: "New tape" }));
    expect(confirm).not.toHaveBeenCalled();

    // The tape above was reset, so load it again, edit it, and ask.
    await user.click(await screen.findByRole("button", { name: /^load/i }));
    await screen.findByText("Tape loaded.");
    await user.click(screen.getByRole("button", { name: /remove song 1/i }));
    await user.click(screen.getByRole("button", { name: "New tape" }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("asks again after a saved tape is edited", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "One")]);
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("(open)");
    await user.click(screen.getByRole("radio", { name: /c-90/i }));

    await user.click(screen.getByRole("button", { name: "New tape" }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("asks when the open tape was deleted, because what is on screen is no longer saved", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "One")]);
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("(open)");
    await user.click(screen.getByRole("button", { name: /^delete/i }));
    await screen.findByText("Tape deleted.");
    confirm.mockClear();
    confirm.mockReturnValue(false);

    await user.click(screen.getByRole("button", { name: "New tape" }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("does not let a slow link refresh of the old tape write into the new one", async () => {
    await saveTape(makeMixtape(), [track("1"), track("2")]);
    let finish!: (tracks: Track[]) => void;
    resolveMock.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: /^load/i }));
    await screen.findByText(/refreshing track links/i);

    await user.click(screen.getByRole("button", { name: "New tape" }));
    finish([track("1"), track("2")]);

    await waitFor(() => expect(screen.getByText("Started a new tape.")).toBeInTheDocument());
    expect(screen.queryByRole("list", { name: /side a tracklist/i })).not.toBeInTheDocument();
  });
});

describe("App: Load tape", () => {
  it("asks first when there are unsaved changes, and keeps the tape on Cancel", async () => {
    await saveTape(makeMixtape(), [track("1", "Saved one"), track("2", "Saved two")]);
    resolveMock.mockResolvedValue([track("1", "Saved one"), track("2", "Saved two")]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("9", "Unsaved song")]);

    await user.click(await screen.findByRole("button", { name: /^load/i }));

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(sideA().getByText("Unsaved song", { selector: "p" })).toBeInTheDocument();
    expect(sideA().queryByText("Saved one", { selector: "p" })).not.toBeInTheDocument();
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("loads the saved tape after the user confirms", async () => {
    await saveTape(makeMixtape(), [track("1", "Saved one"), track("2", "Saved two")]);
    resolveMock.mockResolvedValue([track("1", "Saved one"), track("2", "Saved two")]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("9", "Unsaved song")]);

    await user.click(await screen.findByRole("button", { name: /^load/i }));

    await screen.findByText("Tape loaded.");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(sideA().getByText("Saved one", { selector: "p" })).toBeInTheDocument();
    expect(sideA().queryByText("Unsaved song", { selector: "p" })).not.toBeInTheDocument();
  });

  it("asks for an unsaved design-only edit too, using the same check as New tape", async () => {
    await saveTape(makeMixtape(), [track("1"), track("2")]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole("radio", { name: /neon/i }));

    await user.click(await screen.findByRole("button", { name: /^load/i }));

    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("does not ask on a blank tape or right after a load", async () => {
    await saveTape(makeMixtape(), [track("1"), track("2")]);
    resolveMock.mockResolvedValue([track("1"), track("2")]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: /^load/i }));
    await screen.findByText("Tape loaded.");
    await user.click(screen.getByRole("button", { name: /^load/i }));
    await screen.findByText("Tape loaded.");

    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("App: a track on both sides", () => {
  it("disables Add for a search result that is already on Side B", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "One")]);
    await generateSideB(user, ["8"]);

    searchMock.mockResolvedValue([track("8", "Song 8")]);
    const box = screen.getByRole("searchbox", { name: /search songs/i });
    await user.clear(box);
    await user.type(box, "other");

    const results = within(await screen.findByRole("list", { name: "Search results" }));
    expect(results.getByRole("button", { name: /add song 8/i })).toBeDisabled();
    expect(results.getByText("Already on this tape")).toBeInTheDocument();
  });

  it("disables Add for a search result that is already on Side A", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "One")]);
    const results = within(screen.getByRole("list", { name: "Search results" }));
    expect(results.getByRole("button", { name: /add one/i })).toBeDisabled();
    expect(results.getByText("Already on this tape")).toBeInTheDocument();
  });
});

describe("App: Side B out of date hint", () => {
  it("appears when Side A changes after Side B was generated, without clearing Side B", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "One")]);
    await generateSideB(user, ["8"]);
    expect(screen.queryByText(STALE)).not.toBeInTheDocument();

    await addToSideA(user, [track("2", "Two")]);

    expect(screen.getByText(STALE)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Side B tracklist" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Generate Side B" })).toBeEnabled();
  });

  it("goes away after Side B is generated again", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "One")]);
    await generateSideB(user, ["8"]);
    await addToSideA(user, [track("2", "Two")]);
    expect(screen.getByText(STALE)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Generate Side B" }));

    await waitFor(() => expect(screen.queryByText(STALE)).not.toBeInTheDocument());
  });

  it("does not appear without Side B", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "One")]);
    await addToSideA(user, [track("2", "Two")]);
    expect(screen.queryByText(STALE)).not.toBeInTheDocument();
  });

  it("goes away when Side B is cleared", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "One")]);
    await generateSideB(user, ["8"]);
    await addToSideA(user, [track("2", "Two")]);
    await user.click(screen.getByRole("button", { name: "Clear Side B" }));
    expect(screen.queryByText(STALE)).not.toBeInTheDocument();
  });
});
