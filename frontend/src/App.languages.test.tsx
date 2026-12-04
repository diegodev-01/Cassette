import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as resolveApi from "./api/resolve";
import * as searchApi from "./api/search";
import * as sideBApi from "./api/sideB";
import App from "./App";
import { languageLabel } from "./domain/language";
import { encodeShareUrl } from "./share/payload";
import { openMixtapeDB } from "./storage/db";
import { listTapes, saveTape } from "./storage/tapes";
import { openLibrary, openShare, selectTab } from "./test/console";
import { makeDesign, makeMixtape, makeSideBResponse, makeTrack } from "./test/fixtures";
import type { LanguageCode, SideBEntry } from "./types/sideB";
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

const KEY = "mixtape:sideBLanguages";

const track = (id: string, title = `Song ${id}`) =>
  makeTrack({ track_id: `dz_${id}`, title, duration_sec: 200 });

const entry = (id: string, language: LanguageCode | null): SideBEntry => ({
  track: track(id),
  explainability_note: `Because of ${id}.`,
  origin: "live",
  language,
});

const sideBList = () => within(screen.getByRole("list", { name: "Side B tracklist" }));
const summary = (text: string) => screen.getByText(text);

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

async function choose(user: ReturnType<typeof userEvent.setup>, ...codes: LanguageCode[]) {
  await selectTab("Side B", user);
  const details = screen.getByText(/^Languages: /).closest("details")!;
  if (!details.hasAttribute("open")) await user.click(screen.getByText(/^Languages: /));
  for (const code of codes) {
    await user.click(screen.getByRole("checkbox", { name: languageLabel(code) }));
  }
}

/** Opens the Share modal, reads the link, and closes the modal again. */
async function readShareLink(user: ReturnType<typeof userEvent.setup>): Promise<string> {
  const share = await openShare(user);
  const value = (share.getByLabelText("Share link") as HTMLInputElement).value;
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  return value;
}

/** Opens the Library drawer and loads the first saved tape. Loading closes the drawer. */
async function loadFirstTape(user: ReturnType<typeof userEvent.setup>) {
  const library = await openLibrary(user);
  await user.click(await library.findByRole("button", { name: /^load/i }));
}

beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  searchMock.mockReset();
  resolveMock.mockReset();
  resolveMock.mockResolvedValue([]);
  recommendMock.mockReset();
});

describe("App: Side B languages", () => {
  it("starts on Any language and sends an empty selection", async () => {
    recommendMock.mockResolvedValue(makeSideBResponse({ side_b_tracks: [entry("8", "es")] }));
    const user = userEvent.setup();
    render(<App />);
    expect(summary("Languages: Any")).toBeInTheDocument();

    await addToSideA(user, [track("1", "Around the World")]);
    await selectTab("Side B", user);
    await user.click(screen.getByRole("button", { name: "Generate Side B" }));
    await screen.findByRole("list", { name: "Side B tracklist" });

    expect(recommendMock.mock.calls[0][0].languages).toEqual([]);
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("sends the chosen languages and remembers them in localStorage", async () => {
    recommendMock.mockResolvedValue(makeSideBResponse({ side_b_tracks: [entry("8", "es")] }));
    const user = userEvent.setup();
    render(<App />);
    await choose(user, "es", "en");
    expect(summary("Languages: English, Español")).toBeInTheDocument();
    expect(window.localStorage.getItem(KEY)).toBe('["en","es"]');

    await addToSideA(user, [track("1", "Around the World")]);
    await selectTab("Side B", user);
    await user.click(screen.getByRole("button", { name: "Generate Side B" }));
    await screen.findByRole("list", { name: "Side B tracklist" });

    expect(recommendMock.mock.calls[0][0].languages).toEqual(["en", "es"]);
  });

  it("remembers the choice of Any too, once the user went back to it", async () => {
    const user = userEvent.setup();
    render(<App />);
    await choose(user, "es");
    await user.click(screen.getByRole("checkbox", { name: "Any language" }));
    expect(window.localStorage.getItem(KEY)).toBe("[]");
    expect(summary("Languages: Any")).toBeInTheDocument();
  });

  it("starts the next visit with the last used selection", () => {
    window.localStorage.setItem(KEY, '["ja","ko"]');
    render(<App />);
    expect(summary("Languages: 日本語, 한국어")).toBeInTheDocument();
  });

  it.each([
    ["malformed JSON", "{oops"],
    ["an unknown code", '["es","xx"]'],
    ["a repeated code", '["es","es"]'],
    ["a string", '"es"'],
  ])("falls back to Any when the stored value is %s", (_name, raw) => {
    window.localStorage.setItem(KEY, raw);
    render(<App />);
    expect(summary("Languages: Any")).toBeInTheDocument();
  });

  it("gives a new tape the last used selection", async () => {
    window.localStorage.setItem(KEY, '["fr"]');
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Around the World")]);
    await choose(user, "es"); // fr + es, remembered as the last used
    expect(window.localStorage.getItem(KEY)).toBe('["es","fr"]');

    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("Tape saved on this device.");
    await user.click(screen.getByRole("button", { name: "New tape" }));

    expect(await screen.findByText("Started a new tape.")).toBeInTheDocument();
    expect(summary("Languages: Español, Français")).toBeInTheDocument();
  });

  it("saves the selection and the entry languages with the tape, and loads them back", async () => {
    recommendMock.mockResolvedValue(
      makeSideBResponse({ side_b_tracks: [entry("8", "es"), entry("9", "fr"), entry("10", null)] }),
    );
    const user = userEvent.setup();
    const first = render(<App />);
    await choose(user, "es");
    await addToSideA(user, [track("1", "Around the World")]);
    await selectTab("Side B", user);
    await user.click(screen.getByRole("button", { name: "Generate Side B" }));
    await screen.findByRole("list", { name: "Side B tracklist" });
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("Tape saved on this device.");

    const { tapes } = await listTapes();
    expect(tapes[0].side_b_languages).toEqual(["es"]);
    expect(tapes[0].side_b.map((e) => e.language)).toEqual(["es", "fr", undefined]);

    // A new session that remembers nothing: the tape brings its own selection.
    first.unmount();
    window.localStorage.clear();
    resolveMock.mockResolvedValue([track("1", "Around the World"), track("8"), track("9"), track("10")]);
    render(<App />);
    expect(summary("Languages: Any")).toBeInTheDocument();
    await loadFirstTape(user);
    await screen.findByText("Tape loaded.");
    await selectTab("Side B", user);

    expect(summary("Languages: Español")).toBeInTheDocument();
    const [spanish, french, unknown] = sideBList().getAllByRole("listitem");
    expect(within(spanish).getByRole("img", { name: "Spanish" })).toHaveTextContent("ES");
    expect(within(spanish).queryByText("Other language")).not.toBeInTheDocument();
    expect(within(french).getByRole("img", { name: "French" })).toBeInTheDocument();
    expect(within(french).getByText("Other language")).toBeInTheDocument();
    expect(within(unknown).queryByText("Other language")).not.toBeInTheDocument();
    // Loading a tape does not change the remembered default.
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("loads a tape saved before the selection existed as Any language", async () => {
    await saveTape(makeMixtape(), [track("1"), track("2")]);
    const db = await openMixtapeDB();
    const stored = (await db.getAll("tapes"))[0] as unknown as Record<string, unknown>;
    expect(stored).not.toHaveProperty("side_b_languages");
    db.close();
    window.localStorage.setItem(KEY, '["ja"]');
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    const user = userEvent.setup();
    render(<App />);
    expect(summary("Languages: 日本語")).toBeInTheDocument();

    await loadFirstTape(user);

    expect(await screen.findByText(/You're offline/)).toBeInTheDocument();
    expect(summary("Languages: Any")).toBeInTheDocument();
  });

  it("keeps the share link the same whatever the languages are", async () => {
    recommendMock.mockResolvedValue(
      makeSideBResponse({ side_b_tracks: [entry("8", "es"), entry("9", "fr")] }),
    );
    const user = userEvent.setup();
    const first = render(<App />);
    await addToSideA(user, [track("1", "Around the World")]);
    await selectTab("Side B", user);
    await user.click(screen.getByRole("button", { name: "Generate Side B" }));
    await screen.findByRole("list", { name: "Side B tracklist" });
    const anyLink = await readShareLink(user);
    expect(anyLink).toContain("#s=");

    first.unmount();
    window.localStorage.clear();
    const second = render(<App />);
    await choose(user, "es", "ja");
    await addToSideA(user, [track("1", "Around the World")]);
    await selectTab("Side B", user);
    await user.click(screen.getByRole("button", { name: "Generate Side B" }));
    await screen.findByRole("list", { name: "Side B tracklist" });

    expect(await readShareLink(user)).toBe(anyLink);
    second.unmount();
  });

  it("opens a shared tape with the last used selection, since the link does not carry one", async () => {
    window.localStorage.setItem(KEY, '["de"]');
    const result = encodeShareUrl(
      {
        format: "C-60",
        side_a: [{ track_id: "dz_1" }],
        side_b: [{ track_id: "dz_8", explainability_note: "", origin: "catalog" }],
        design: makeDesign(),
      },
      undefined,
      "http://localhost:3000/",
    );
    if (!result.ok) throw new Error("test tape not encodable");
    window.history.replaceState(null, "", `/${result.url.slice(result.url.indexOf("#"))}`);
    resolveMock.mockResolvedValue([track("1"), track("8")]);
    const user = userEvent.setup();
    render(<App />);
    expect(summary("Languages: Deutsch")).toBeInTheDocument();

    await user.click(await within(await screen.findByRole("region", { name: "Shared tape" })).findByRole("button", { name: "Open" }));

    await selectTab("Side B", user);
    await screen.findByRole("list", { name: "Side B tracklist" });
    expect(summary("Languages: Deutsch")).toBeInTheDocument();
    window.history.replaceState(null, "", "/");
  });
});
