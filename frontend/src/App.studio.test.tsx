import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as resolveApi from "./api/resolve";
import * as searchApi from "./api/search";
import * as sideBApi from "./api/sideB";
import App from "./App";
import { DEFAULT_TAPE_DESIGN } from "./domain/design";
import { listTapes, saveTape } from "./storage/tapes";
import {
  VIEWPORT,
  mockViewport,
  openLibrary,
  openShare,
  selectStudioSection,
  selectTab,
} from "./test/console";
import { deckSide } from "./test/deck";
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

const track = (id: string, title = `Song ${id}`) =>
  makeTrack({ track_id: `dz_${id}`, title, duration_sec: 200 });

/** The cassette turns over in 650 ms. Waiting for it gets a longer limit than the 1 s default. */
const FLIP_WAIT = 4000;

const player = () => within(screen.getByRole("region", { name: "Player" }));
const studio = () => within(screen.getByRole("region", { name: "Studio" }));
const bar = () => within(screen.getByRole("navigation", { name: "Cassette" }));
type User = ReturnType<typeof userEvent.setup>;

async function addToSideA(user: User, results: Track[]) {
  await selectTab("Side A", user);
  searchMock.mockResolvedValue(results);
  await user.type(screen.getByRole("searchbox", { name: /search songs/i }), "query");
  for (const result of results) {
    await user.click(
      await screen.findByRole("button", { name: new RegExp(`add ${result.title} to side a`, "i") }),
    );
  }
}

async function generateSideB(user: User) {
  recommendMock.mockResolvedValue(
    makeSideBResponse({
      side_b_tracks: [{ track: track("8", "Digital Love"), explainability_note: "Similar.", origin: "catalog" }],
      profile_match: makeProfileMatch(),
    }),
  );
  await selectTab("Side B", user);
  await user.click(screen.getByRole("button", { name: "Generate Side B" }));
  await screen.findByRole("button", { name: "Flip to Side B" });
}

/** Fills the new v2 fields through the Studio, section by section. */
async function fillStudio(user: User) {
  await selectTab("Studio", user);
  await selectStudioSection("Shell", user);
  await user.click(screen.getByRole("radio", { name: "Matte black" }));
  await selectStudioSection("Label", user);
  await user.click(screen.getByRole("radio", { name: "Typewriter card" }));
  await user.click(
    within(screen.getByRole("group", { name: "Spine typography" })).getByRole("radio", { name: "Pencil" }),
  );
  await user.click(
    within(screen.getByRole("group", { name: "Spine ink" })).getByRole("radio", { name: "Green" }),
  );
  await selectStudioSection("Text", user);
  await user.type(screen.getByRole("textbox", { name: "J-Card title" }), "Night drive");
  await user.type(screen.getByRole("textbox", { name: "Spine text" }), "Summer 94");
  await user.type(screen.getByRole("textbox", { name: "Side A note" }), "Daytime");
  await user.type(screen.getByRole("textbox", { name: "Side B note" }), "After dark");
}

beforeEach(() => {
  searchMock.mockReset();
  resolveMock.mockReset();
  resolveMock.mockResolvedValue([]);
  recommendMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("Studio in the app", () => {
  it("updates the Deck cassette as controls change, with no Apply step", async () => {
    const user = userEvent.setup();
    render(<App />);
    await selectTab("Studio", user);
    expect(screen.queryByRole("button", { name: /apply/i })).not.toBeInTheDocument();

    await selectStudioSection("Shell", user);
    await user.click(screen.getByRole("radio", { name: "Gold Edition" }));
    expect(player().getByText(/Gold Edition shell/)).toBeInTheDocument();

    await selectStudioSection("Label", user);
    await user.click(screen.getByRole("radio", { name: "Retro stripe" }));
    expect(player().getByText(/Retro stripe label/)).toBeInTheDocument();
    const deckCassette = screen.getByRole("region", { name: "Player" }).querySelector("svg[data-template]")!;
    expect(deckCassette).toHaveAttribute("data-template", "retro_stripe");

    await selectStudioSection("Text", user);
    await user.type(screen.getByRole("textbox", { name: "Sticker text" }), "Mix");
    expect(deckCassette.querySelector("text[data-label='sticker']")).toHaveTextContent("Mix");
    await user.type(screen.getByRole("textbox", { name: "Side A note" }), "Daytime");
    expect(deckCassette.querySelector("text[data-label='side-note']")).toHaveTextContent("Daytime");
  });

  it("puts the Side B note on the Deck only once the deck is on Side B", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Around the World")]);
    await generateSideB(user);
    await selectTab("Studio", user);
    await selectStudioSection("Text", user);
    await user.type(screen.getByRole("textbox", { name: "Side A note" }), "Daytime");
    await user.type(screen.getByRole("textbox", { name: "Side B note" }), "After dark");

    const deckNote = () =>
      screen.getByRole("region", { name: "Player" }).querySelector("text[data-label='side-note']");
    expect(deckNote()).toHaveTextContent("Daytime");

    await user.click(screen.getByRole("button", { name: "Flip to Side B" }));
    await waitFor(() => expect(deckNote()).toHaveTextContent("After dark"), { timeout: FLIP_WAIT });
  });
});

describe("Studio: peeking at Side B", () => {
  it("shows the B note in the preview while the deck stays on Side A", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Around the World")]);
    await generateSideB(user);
    await selectTab("Studio", user);
    await selectStudioSection("Text", user);
    await user.type(screen.getByRole("textbox", { name: "Side A note" }), "Daytime");
    await user.type(screen.getByRole("textbox", { name: "Side B note" }), "After dark");

    // Typing the B note brought the B side into the preview. The Deck did not move.
    expect(screen.getByRole("radio", { name: "B side" })).toBeChecked();
    await waitFor(
      () =>
        expect(
          screen.getByTestId("studio-preview").querySelector("text[data-side='B']"),
        ).toHaveTextContent("After dark"),
      { timeout: FLIP_WAIT },
    );
    expect(player().getByRole("button", { name: "Flip to Side B" })).toBeInTheDocument();
    expect(deckSide(screen.getByRole("region", { name: "Player" }))).toBe("A");
    expect(
      screen.getByRole("region", { name: "Player" }).querySelector("text[data-label='side-note']"),
    ).toHaveTextContent("Daytime");
  });

  it("does not change the player: not the side, not the status, not the track", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Around the World")]);
    await generateSideB(user);

    const before = screen.getByRole("region", { name: "Player" }).textContent;
    const beforeLeds = screen.getByRole("region", { name: "Player" }).querySelectorAll("[data-active='true']").length;

    await selectTab("Studio", user);
    await user.click(screen.getByRole("radio", { name: "B side" }));
    await waitFor(
      () =>
        expect(screen.getByTestId("studio-preview").querySelector(".cassette-flip")).toHaveAttribute(
          "data-side",
          "B",
        ),
      { timeout: FLIP_WAIT },
    );
    await user.click(screen.getByRole("radio", { name: "A side" }));
    await user.click(screen.getByRole("radio", { name: "B side" }));

    expect(screen.getByRole("region", { name: "Player" }).textContent).toBe(before);
    expect(
      screen.getByRole("region", { name: "Player" }).querySelectorAll("[data-active='true']"),
    ).toHaveLength(beforeLeds);
    expect(player().getByRole("button", { name: "Flip to Side B" })).toBeInTheDocument();
    // Still stopped: the one toggle is "Play", latched as stopped, and there is no Pause key.
    expect(player().getByRole("button", { name: "Play" })).toBeEnabled();
    expect(player().getByRole("button", { name: "Play" })).toHaveAttribute("data-state", "stopped");
    expect(player().queryByRole("button", { name: "Pause" })).not.toBeInTheDocument();
    // The Deck's cassette is still on Side A.
    expect(
      screen.getByRole("region", { name: "Player" }).querySelector(".cassette-flip"),
    ).toHaveAttribute("data-side", "A");
  });
});

describe("Studio: v2 fields are persisted", () => {
  it("saves the template, spine and side notes with the tape", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1")]);
    await fillStudio(user);
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await screen.findByText("Tape saved on this device.");

    const { tapes } = await listTapes();
    expect(tapes).toHaveLength(1);
    expect(tapes[0].design).toEqual({
      ...DEFAULT_TAPE_DESIGN,
      shell: "matte_black",
      label_template: "typewriter_card",
      j_card: { title: "Night drive", typography: "marker", ink: "black" },
      spine: { text: "Summer 94", typography: "pencil", ink: "green" },
      side_notes: { a: "Daytime", b: "After dark" },
    });
  });

  it("loads them back into the Studio from the Library", async () => {
    await saveTape(
      makeMixtape({
        design: {
          ...DEFAULT_TAPE_DESIGN,
          shell: "neon",
          label_template: "retro_stripe",
          j_card: { title: "Night drive", typography: "marker", ink: "black" },
          spine: { text: "Summer 94", typography: "pencil", ink: "green" },
          side_notes: { a: "Daytime", b: "After dark" },
        },
      }),
      [track("1"), track("2")],
    );
    resolveMock.mockResolvedValue([track("1"), track("2")]);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await (await openLibrary(user)).findByRole("button", { name: "Load Night drive" }));
    await screen.findByText("Tape loaded.");

    await selectTab("Studio", user);
    await selectStudioSection("Label", user);
    expect(screen.getByRole("radio", { name: "Retro stripe" })).toBeChecked();
    expect(within(screen.getByRole("group", { name: "Spine typography" })).getByRole("radio", { name: "Pencil" })).toBeChecked();
    expect(within(screen.getByRole("group", { name: "Spine ink" })).getByRole("radio", { name: "Green" })).toBeChecked();
    await selectStudioSection("Text", user);
    expect(screen.getByRole("textbox", { name: "Spine text" })).toHaveValue("Summer 94");
    expect(screen.getByRole("textbox", { name: "Side A note" })).toHaveValue("Daytime");
    expect(screen.getByRole("textbox", { name: "Side B note" })).toHaveValue("After dark");
    // And the Deck shows them.
    expect(
      screen.getByRole("region", { name: "Player" }).querySelector("svg[data-template='retro_stripe']"),
    ).not.toBeNull();
  });

  it("loads a tape that was saved before version 2, with the defaults", async () => {
    // A record as the first design version wrote it.
    const db = await (await import("./storage/db")).openMixtapeDB();
    await db.put("tapes", {
      ...makeMixtape(),
      design: {
        schema_version: 1,
        shell: "gold",
        j_card: { title: "Old tape", typography: "pencil", ink: "blue" },
        center_sticker: { text: "", typography: "marker", ink: "black" },
        dedication: "",
      },
    } as never);
    db.close();
    resolveMock.mockResolvedValue([track("1"), track("2")]);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await (await openLibrary(user)).findByRole("button", { name: "Load Old tape" }));
    await screen.findByText("Tape loaded.");

    await selectTab("Studio", user);
    await selectStudioSection("Label", user);
    expect(screen.getByRole("radio", { name: "Classic lined" })).toBeChecked();
    await selectStudioSection("Text", user);
    expect(screen.getByRole("textbox", { name: "J-Card title" })).toHaveValue("Old tape");
    expect(screen.getByRole("textbox", { name: "Spine text" })).toHaveValue("");
    expect(screen.getByRole("textbox", { name: "Side B note" })).toHaveValue("");
  });
});

describe("Studio: the share modal follows it", () => {
  it("reflects the template and the notes in the Share preview", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1")]);
    await selectTab("Studio", user);
    await selectStudioSection("Label", user);
    await user.click(screen.getByRole("radio", { name: "Retro stripe" }));
    await selectStudioSection("Text", user);
    await user.type(screen.getByRole("textbox", { name: "Side A note" }), "Daytime");
    await user.type(screen.getByRole("textbox", { name: "Side B note" }), "After dark");

    const share = await openShare(user);
    const card = share.getByRole("figure", { name: "Tape card" });
    expect(card.querySelector("svg[data-template='retro_stripe']")).not.toBeNull();
    expect(card).toHaveTextContent("A: Daytime");
    expect(card).toHaveTextContent("B: After dark");
  });
});

describe("Studio on mobile", () => {
  beforeEach(() => {
    mockViewport(VIEWPORT.mobile);
  });

  it("opens from the Studio button as a full-height sheet, not as a panel", async () => {
    const user = userEvent.setup();
    render(<App />);
    const button = bar().getByRole("button", { name: "Studio" });
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "Studio" })).not.toBeInTheDocument();

    await user.click(button);
    const dialog = await screen.findByRole("dialog", { name: "Studio" });
    const layer = dialog.closest(".ui-dialog-layer");
    expect(layer).toHaveAttribute("data-variant", "sheet");
    expect(layer).toHaveAttribute("data-full", "true");
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(button).not.toHaveAttribute("aria-current");
    // Side A stays the current panel behind it.
    expect(bar().getByRole("button", { name: "Side A" })).toHaveAttribute("aria-current", "page");
  });

  it("has its own compact live preview at the top, before the controls", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(bar().getByRole("button", { name: "Studio" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Studio" }));
    const preview = dialog.getByTestId("studio-preview");
    const tablist = dialog.getByRole("tablist", { name: "Studio sections" });
    expect(preview.compareDocumentPosition(tablist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(preview.querySelector("svg[data-compact='true']")).not.toBeNull();
  });

  it("updates the sheet's preview while typing, with no Apply button", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(bar().getByRole("button", { name: "Studio" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Studio" }));
    await user.click(dialog.getByRole("tab", { name: "Text" }));
    await user.type(dialog.getByRole("textbox", { name: "Sticker text" }), "Mix");
    expect(
      dialog.getByTestId("studio-preview").querySelector("text[data-label='sticker']"),
    ).toHaveTextContent("Mix");
    expect(dialog.queryByRole("button", { name: /apply/i })).not.toBeInTheDocument();
  });

  it("moves focus into the sheet, traps Tab, and closes with Escape, giving focus back", async () => {
    const user = userEvent.setup();
    render(<App />);
    const button = bar().getByRole("button", { name: "Studio" });
    await user.click(button);
    const dialog = await screen.findByRole("dialog", { name: "Studio" });
    expect(dialog.contains(document.activeElement)).toBe(true);

    for (let i = 0; i < 30; i += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("closes with the close button and with a click on the backdrop", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(bar().getByRole("button", { name: "Studio" }));
    const dialog = await screen.findByRole("dialog", { name: "Studio" });
    await user.click(within(dialog).getByRole("button", { name: /close/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(bar().getByRole("button", { name: "Studio" }));
    const again = await screen.findByRole("dialog", { name: "Studio" });
    await user.click(again.closest(".ui-dialog-layer")!.querySelector(".ui-dialog-backdrop")!);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps the edits after the sheet is closed", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(bar().getByRole("button", { name: "Studio" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Studio" }));
    await user.click(dialog.getByRole("tab", { name: "Text" }));
    await user.type(dialog.getByRole("textbox", { name: "Spine text" }), "Kept");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(bar().getByRole("button", { name: "Studio" }));
    const reopened = within(await screen.findByRole("dialog", { name: "Studio" }));
    await user.click(reopened.getByRole("tab", { name: "Text" }));
    expect(reopened.getByRole("textbox", { name: "Spine text" })).toHaveValue("Kept");
  });

  it("has no Studio tab in the page on mobile, so nothing is in it twice", async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(screen.queryByRole("tab", { name: "Studio" })).not.toBeInTheDocument();
    await user.click(bar().getByRole("button", { name: "Studio" }));
    await screen.findByRole("dialog", { name: "Studio" });
    expect(screen.getAllByRole("region", { name: "Studio" })).toHaveLength(1);
  });

  it("turns the open sheet into the Studio tab when the screen gets wider", async () => {
    const user = userEvent.setup();
    const viewport = mockViewport(VIEWPORT.mobile);
    render(<App />);
    await user.click(bar().getByRole("button", { name: "Studio" }));
    await screen.findByRole("dialog", { name: "Studio" });

    viewport.setWidth(VIEWPORT.desktop);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Studio" })).not.toBeInTheDocument());
    expect(screen.getByRole("tab", { name: "Studio" })).toHaveAttribute("aria-selected", "true");
    expect(studio().getByRole("tab", { name: "Shell" })).toBeInTheDocument();
  });

  it("falls back to Side A when a selected Studio tab meets a narrow screen, and brings it back", async () => {
    const user = userEvent.setup();
    const viewport = mockViewport(VIEWPORT.desktop);
    render(<App />);
    await selectTab("Studio", user);

    viewport.setWidth(VIEWPORT.mobile);
    expect(bar().getByRole("button", { name: "Side A" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("region", { name: "Studio" })).not.toBeInTheDocument();

    viewport.setWidth(VIEWPORT.desktop);
    expect(screen.getByRole("tab", { name: "Studio" })).toHaveAttribute("aria-selected", "true");
  });
});
