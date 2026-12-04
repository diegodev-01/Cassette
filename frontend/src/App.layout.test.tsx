import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as resolveApi from "./api/resolve";
import * as searchApi from "./api/search";
import App from "./App";
import { saveTape } from "./storage/tapes";
import {
  VIEWPORT,
  mockViewport,
  openLibrary,
  openShare,
  selectStudioSection,
  selectTab,
  toastRegion,
} from "./test/console";
import { makeMixtape, makeTrack } from "./test/fixtures";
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

const track = (id: string, title = `Song ${id}`) =>
  makeTrack({ track_id: `dz_${id}`, title, duration_sec: 200 });

async function addToSideA(user: ReturnType<typeof userEvent.setup>, results: Track[]) {
  searchMock.mockResolvedValue(results);
  await user.type(screen.getByRole("searchbox", { name: /search songs/i }), "query");
  for (const result of results) {
    await user.click(
      await screen.findByRole("button", { name: new RegExp(`add ${result.title} to side a`, "i") }),
    );
  }
}

const tab = (name: string) => screen.getByRole("tab", { name });
const bar = () => within(screen.getByRole("navigation", { name: "Cassette" }));

beforeEach(() => {
  searchMock.mockReset();
  // A search that fires after a test has finished typing must still get a promise back.
  searchMock.mockResolvedValue([]);
  resolveMock.mockReset();
  resolveMock.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("Console layout: desktop", () => {
  it("has a header and a main landmark, and no bottom bar", () => {
    render(<App />);
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Cassette" })).toBeInTheDocument();
  });

  it("puts the tape actions in the header, and Share in the share bar under it, not in the header", () => {
    render(<App />);
    const header = within(screen.getByRole("banner"));
    for (const name of ["New tape", "Save tape", "Library"]) {
      expect(header.getByRole("button", { name })).toBeInTheDocument();
    }
    expect(header.queryByRole("button", { name: /^Share/ })).not.toBeInTheDocument();
    const bar = screen.getByRole("region", { name: "Share bar" });
    expect(within(bar).getByRole("button", { name: "Share…" })).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Copy link" })).toBeInTheDocument();
  });

  it("shows the J-Card title, or 'Untitled tape', and a marker for unsaved changes", async () => {
    const user = userEvent.setup();
    render(<App />);
    const header = within(screen.getByRole("banner"));
    expect(header.getByText("Untitled tape")).toBeInTheDocument();
    expect(header.queryByText(/unsaved changes/i)).not.toBeInTheDocument();

    await selectTab("Studio", user);
    await selectStudioSection("Text", user);
    await user.type(screen.getByRole("textbox", { name: "J-Card title" }), "Road trip");
    expect(header.getByText("Road trip")).toBeInTheDocument();
    expect(header.getByText(/unsaved changes/i)).toBeInTheDocument();

    await selectTab("Side A", user);
    await addToSideA(user, [track("1")]);
    await user.click(header.getByRole("button", { name: "Save tape" }));
    await waitFor(() => expect(header.queryByText(/unsaved changes/i)).not.toBeInTheDocument());
  });

  it("keeps the Deck on screen: player and share meter", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1")]);
    expect(screen.getByRole("region", { name: "Player" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("group", { name: "Share size" })).toBeInTheDocument());
    // Another tab does not take the Deck away.
    await selectTab("Studio", user);
    expect(screen.getByRole("region", { name: "Player" })).toBeInTheDocument();
  });

  it("shows each side's capacity in its own Workbench tab, never in the Deck", async () => {
    const user = userEvent.setup();
    await saveTape(
      makeMixtape({
        side_b: [{ track_id: "dz_3", explainability_note: "n", origin: "catalog" }],
      }),
      [track("1"), track("2"), track("3")],
    );
    setOffline();
    render(<App />);
    const library = await openLibrary(user);
    await user.click(await library.findByRole("button", { name: /^load/i }));
    await screen.findByText(/you're offline/i);

    const deck = within(screen.getByRole("region", { name: "Player" }));
    expect(deck.queryByRole("progressbar", { name: /capacity/i })).not.toBeInTheDocument();
    expect(screen.getAllByRole("progressbar", { name: /capacity/i })).toHaveLength(1);
    expect(
      within(screen.getByRole("tabpanel", { name: "Side A" })).getByRole("progressbar", { name: "Side A capacity" }),
    ).toBeInTheDocument();
    await selectTab("Side B", user);
    // One bar at a time: each tab has its own, and the hidden tab's bar is out of the page.
    expect(screen.getAllByRole("progressbar", { name: /capacity/i })).toHaveLength(1);
    expect(
      within(screen.getByRole("tabpanel", { name: "Side B" })).getByRole("progressbar", { name: "Side B capacity" }),
    ).toBeInTheDocument();
    expect(deck.queryByRole("progressbar", { name: /capacity/i })).not.toBeInTheDocument();
  });

  it("opens the recipient's Shared tape as a card above the console, not as a dialog", async () => {
    window.history.replaceState(null, "", "/#s=junk");
    render(<App />);
    expect(await screen.findByRole("alert", { name: "Shared tape" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("Console layout: page height", () => {
  // `sr-only` text is absolutely positioned. A container with `overflow` clips it only when the
  // container is its containing block, so every scroll container must be `relative`. If not, the
  // hidden labels of rows below the fold stretch the page past the screen (measured: 241 px at
  // 1280x800). jsdom has no layout, so this pins the rule that fixes it.
  it("makes the page and every scroll container a containing block for sr-only text", () => {
    const { container } = render(<App />);
    const root = container.firstElementChild!;
    expect(root.className).toContain("lg:overflow-hidden");
    expect(root.className.split(" ")).toContain("relative");
    const workbench = screen.getByRole("region", { name: "Workbench" });
    expect(workbench.className.split(" ")).toContain("relative");
    expect(screen.getByRole("tabpanel", { name: "Side A" }).className.split(" ")).toContain("relative");
    expect(screen.getByRole("region", { name: "Player" }).parentElement!.className.split(" ")).toContain("relative");
  });

  // Measured in a browser: on a phone the Deck fills the screen, so the Workbench has to be
  // reachable by scrolling `main`, and on a tablet the header has to stay in view.
  it("scrolls the content on mobile inside `main`, and keeps the header sticky", () => {
    render(<App />);
    const main = screen.getByRole("main").className.split(" ");
    expect(main).toContain("max-md:overflow-y-auto");
    expect(screen.getByRole("region", { name: "Workbench" }).className.split(" ")).toContain("max-md:flex-none");
    // The header and the share bar under it are one sticky piece.
    const piece = screen.getByRole("banner").parentElement!;
    expect(piece.className.split(" ")).toContain("sticky");
    expect(piece).toContainElement(screen.getByRole("region", { name: "Share bar" }));
  });
});

describe("Console layout: Workbench tabs", () => {
  it("has Side A, Side B and Studio tabs, with Side A selected", () => {
    render(<App />);
    expect(screen.getByRole("tablist", { name: "Workbench panels" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab").map((node) => node.textContent)).toEqual([
      "Side A",
      "Side B",
      "Studio",
    ]);
    expect(tab("Side A")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Side A" })).toBeInTheDocument();
  });

  it("holds each editor in its tab", () => {
    render(<App />);
    expect(within(screen.getByRole("tabpanel", { name: "Side A" })).getByRole("searchbox")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "J-Card title" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Generate Side B" })).not.toBeInTheDocument();
  });

  it("switches with the arrow keys, and keeps what was typed in a panel", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.type(screen.getByRole("searchbox", { name: /search songs/i }), "bowie");
    tab("Side A").focus();

    await user.keyboard("{ArrowRight}");
    expect(tab("Side B")).toHaveFocus();
    expect(screen.getByRole("button", { name: "Generate Side B" })).toBeInTheDocument();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("region", { name: "Studio" })).toBeInTheDocument();

    await user.keyboard("{Home}");
    expect(screen.getByRole("searchbox", { name: /search songs/i })).toHaveValue("bowie");
  });

  it("has a skip link that moves focus to the Workbench", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.tab();
    const skip = screen.getByRole("link", { name: "Skip to workbench" });
    expect(skip).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("region", { name: "Workbench" })).toHaveFocus();
    expect(window.location.hash).toBe("");
  });
});

describe("Console layout: Library drawer and Share modal", () => {
  it("opens the Library as a drawer, closes with Escape, and gives focus back", async () => {
    const user = userEvent.setup();
    render(<App />);
    const button = screen.getByRole("button", { name: "Library" });

    await user.click(button);
    const dialog = await screen.findByRole("dialog", { name: "Saved tapes" });
    expect(dialog.closest(".ui-dialog-layer")).toHaveAttribute("data-variant", "drawer");
    expect(within(dialog).getByText("No saved tapes yet.")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(button).toHaveFocus();
  });

  it("closes the drawer when a tape is loaded", async () => {
    await saveTape(makeMixtape(), [track("1"), track("2")]);
    const user = userEvent.setup();
    render(<App />);
    const library = await openLibrary(user);
    await user.click(await library.findByRole("button", { name: /^load/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText(/tape loaded/i)).toBeInTheDocument();
  });

  it("keeps the drawer open after a delete", async () => {
    await saveTape(makeMixtape(), [track("1"), track("2")]);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(<App />);
    const library = await openLibrary(user);
    await user.click(await library.findByRole("button", { name: /^delete/i }));
    expect(await library.findByText("No saved tapes yet.")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Saved tapes" })).toBeInTheDocument();
  });

  it("opens Share as a centred modal, and the background is inert while it is open", async () => {
    const user = userEvent.setup();
    const { container } = render(<App />);
    await user.click(screen.getByRole("button", { name: "Share…" }));
    const dialog = await screen.findByRole("dialog", { name: "Share" });
    expect(dialog.closest(".ui-dialog-layer")).toHaveAttribute("data-variant", "modal");
    expect(container).toHaveAttribute("inert");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(container).not.toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "Share…" })).toHaveFocus();
  });

  it("holds the library and the share modal one at a time without leaving the page inert", async () => {
    const user = userEvent.setup();
    const { container } = render(<App />);
    await openLibrary(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await openShare(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(container).not.toHaveAttribute("inert");
    expect(document.body.style.overflow).toBe("");
  });
});

describe("Console layout: toast region", () => {
  it("has one polite region for the whole app, outside the page container", () => {
    const { container } = render(<App />);
    const regions = screen.getAllByRole("status", { name: "Notifications" });
    expect(regions).toHaveLength(1);
    expect(regions[0]).toHaveAttribute("aria-live", "polite");
    expect(container.contains(regions[0])).toBe(false);
    expect(document.querySelectorAll("[data-ui='toast-region']")).toHaveLength(1);
  });

  it("confirms a track added to Side A", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1", "Around the World")]);
    expect(toastRegion()).toHaveTextContent("Added “Around the World” to Side A.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("confirms a save, and keeps the region live while the Library is open", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1")]);
    await openLibrary(user);
    await user.click(screen.getByRole("button", { name: "Save tape" }));
    await waitFor(() => expect(toastRegion()).toHaveTextContent("Tape saved on this device."));
    expect(document.querySelector("[data-ui='toast-region']")).not.toHaveAttribute("inert");
  });

  it("says when the connection goes away and comes back, and leaves the reason on Play", async () => {
    let online = true;
    vi.spyOn(window.navigator, "onLine", "get").mockImplementation(() => online);
    const user = userEvent.setup();
    render(<App />);
    await addToSideA(user, [track("1")]);

    online = false;
    act(() => void window.dispatchEvent(new Event("offline")));
    expect(toastRegion()).toHaveTextContent("You're offline.");
    expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
    // The reason stays as text for Play, and is not a second live region.
    expect(screen.getByText(/playback needs a connection/i)).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Connection" })).not.toBeInTheDocument();

    online = true;
    act(() => void window.dispatchEvent(new Event("online")));
    expect(toastRegion()).toHaveTextContent("Back online.");
  });
});

describe("Console layout: tablet", () => {
  it("keeps the tab list and the header actions, with a compact Deck and no bottom bar", () => {
    mockViewport(VIEWPORT.tablet);
    render(<App />);
    expect(screen.getByRole("tablist")).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Library" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Share…" })).toBeInTheDocument();
    // The compact Deck drops the decorative equalizer.
    expect(screen.queryByText("Decorative meter")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it("shows the equalizer on desktop", () => {
    mockViewport(VIEWPORT.desktop);
    render(<App />);
    expect(screen.getByText("Decorative meter")).toBeInTheDocument();
  });
});

describe("Console layout: mobile", () => {
  beforeEach(() => {
    mockViewport(VIEWPORT.mobile);
  });

  it("has a bottom navigation with five labelled buttons, and no tab list", () => {
    render(<App />);
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(bar().getAllByRole("button").map((node) => node.textContent)).toEqual([
      "Side A",
      "Side B",
      "Studio",
      "Library",
      "Share",
    ]);
  });

  it("keeps only the wordmark, New and Save in the header", () => {
    render(<App />);
    const header = within(screen.getByRole("banner"));
    expect(header.getByRole("heading", { name: "Cassette" })).toBeInTheDocument();
    expect(header.getByRole("button", { name: "New tape" })).toBeInTheDocument();
    expect(header.getByRole("button", { name: "Save tape" })).toBeInTheDocument();
    expect(header.queryByRole("button", { name: "Library" })).not.toBeInTheDocument();
    expect(header.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
    expect(header.queryByText("Untitled tape")).not.toBeInTheDocument();
  });

  it("switches the panel from the bar, and marks the current one with aria-current", async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(bar().getByRole("button", { name: "Side A" })).toHaveAttribute("aria-current", "page");
    expect(bar().getByRole("button", { name: "Side B" })).not.toHaveAttribute("aria-current");

    await user.click(bar().getByRole("button", { name: "Side B" }));
    expect(bar().getByRole("button", { name: "Side B" })).toHaveAttribute("aria-current", "page");
    expect(bar().getByRole("button", { name: "Side A" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("tabpanel", { name: "Side B" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Generate Side B" })).toBeInTheDocument();

    // Studio is not a panel on mobile: it opens a sheet, so it is never the current page.
    expect(bar().getByRole("button", { name: "Studio" })).not.toHaveAttribute("aria-current");
  });

  it("brings the Workbench into view when a panel is chosen, since the Deck fills the screen", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const user = userEvent.setup();
    render(<App />);
    await user.click(bar().getByRole("button", { name: "Side B" }));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(scrollIntoView.mock.contexts[0]).toBe(screen.getByRole("region", { name: "Workbench" }));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
    await user.click(bar().getByRole("button", { name: "Side A" }));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2));
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("does the same for the tabs on a tablet, and not on a desktop", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    mockViewport(VIEWPORT.tablet);
    const user = userEvent.setup();
    const first = render(<App />);
    await user.click(tab("Side B"));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    first.unmount();
    scrollIntoView.mockClear();
    mockViewport(VIEWPORT.desktop);
    render(<App />);
    await user.click(tab("Side B"));
    expect(scrollIntoView).not.toHaveBeenCalled();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("does not mark Library or Share as the current panel", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(bar().getByRole("button", { name: "Library" }));
    await screen.findByRole("dialog", { name: "Saved tapes" });
    expect(bar().getByRole("button", { name: "Library" })).not.toHaveAttribute("aria-current");
    expect(bar().getByRole("button", { name: "Library" })).toHaveAttribute("aria-expanded", "true");
    expect(bar().getByRole("button", { name: "Side A" })).toHaveAttribute("aria-current", "page");
  });

  it("opens the Library as a bottom sheet and gives focus back to the bar button", async () => {
    const user = userEvent.setup();
    render(<App />);
    const button = bar().getByRole("button", { name: "Library" });
    await user.click(button);

    const dialog = await screen.findByRole("dialog", { name: "Saved tapes" });
    expect(dialog.closest(".ui-dialog-layer")).toHaveAttribute("data-variant", "sheet");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(button).toHaveFocus();
  });

  it("opens Share as a full-height sheet", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(bar().getByRole("button", { name: "Share" }));
    const dialog = await screen.findByRole("dialog", { name: "Share" });
    const layer = dialog.closest(".ui-dialog-layer");
    expect(layer).toHaveAttribute("data-variant", "sheet");
    expect(layer).toHaveAttribute("data-full", "true");
  });

  it("shows Side A capacity at the top of the Side A panel, since the Deck is compact", () => {
    render(<App />);
    const panel = within(screen.getByRole("tabpanel", { name: "Side A" }));
    expect(panel.getByRole("progressbar", { name: "Side A capacity" })).toBeInTheDocument();
    expect(screen.getAllByRole("progressbar", { name: /capacity/i })).toHaveLength(1);
  });

  it("follows a resize: the bar appears below 768px and goes away above it", () => {
    const viewport = mockViewport(VIEWPORT.desktop);
    render(<App />);
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.getByRole("tablist")).toBeInTheDocument();

    viewport.setWidth(VIEWPORT.mobile);
    expect(screen.getByRole("navigation", { name: "Cassette" })).toBeInTheDocument();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(bar().getByRole("button", { name: "Library" })).toBeInTheDocument();

    viewport.setWidth(VIEWPORT.tablet);
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.getByRole("tablist")).toBeInTheDocument();
  });

  it("keeps the panel selection across a resize", async () => {
    const user = userEvent.setup();
    const viewport = mockViewport(VIEWPORT.mobile);
    render(<App />);
    await user.click(bar().getByRole("button", { name: "Studio" }));
    viewport.setWidth(VIEWPORT.desktop);
    expect(tab("Studio")).toHaveAttribute("aria-selected", "true");
  });
});

function setOffline() {
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
}
