import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as resolveApi from "./api/resolve";
import * as searchApi from "./api/search";
import App from "./App";
import { COPIED_RESET_MS } from "./share/copy";
import { VIEWPORT, mockViewport, toastRegion } from "./test/console";
import { makeTrack } from "./test/fixtures";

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

async function addTrack(user: ReturnType<typeof userEvent.setup>, title = "Around the World") {
  searchMock.mockResolvedValue([makeTrack({ track_id: "dz_1", title, duration_sec: 200 })]);
  await user.type(screen.getByRole("searchbox", { name: /search songs/i }), "query");
  await user.click(await screen.findByRole("button", { name: new RegExp(`add ${title} to side a`, "i") }));
}

const bar = () => within(screen.getByRole("region", { name: "Share bar" }));

beforeEach(() => {
  searchMock.mockReset();
  searchMock.mockResolvedValue([]);
  resolveMock.mockReset();
  resolveMock.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "clipboard");
  window.history.replaceState(null, "", "/");
});

describe("App: share bar", () => {
  it("sits between the header and the workspace, and replaces the header Share button and the Deck meter", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addTrack(user);

    const header = screen.getByRole("banner");
    const group = screen.getByRole("region", { name: "Share bar" });
    const main = screen.getByRole("main");
    expect(header.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(group.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(header.contains(group)).toBe(false);
    // The size readout is in the bar only: nothing in the Deck column or the header.
    await waitFor(() => expect(screen.getAllByRole("group", { name: "Share size" })).toHaveLength(1));
    expect(group).toContainElement(screen.getByRole("group", { name: "Share size" }));
    expect(within(main).queryByRole("group", { name: "Share size" })).not.toBeInTheDocument();
    expect(within(header).queryByRole("button", { name: /^Share/ })).not.toBeInTheDocument();
  });

  it("has one Copy link, one Share… and one live region for the size, which is not the toast region", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addTrack(user);
    expect(screen.getAllByRole("button", { name: "Copy link" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /^Share/ })).toHaveLength(1);
    // The size and copy messages share one region, in the bar. The Deck column has none for it.
    expect(bar().getAllByRole("status")).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "Player" })).queryByRole("status")).not.toBeInTheDocument();
    expect(toastRegion()).not.toBe(bar().getByRole("status"));
  });

  it("tabs from the header to the share bar to the workspace", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addTrack(user);
    await waitFor(() => expect(bar().getByRole("button", { name: "Copy link" })).toBeEnabled());
    (document.activeElement as HTMLElement).blur();
    document.body.focus();

    const names: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      await user.tab();
      const element = document.activeElement as HTMLElement;
      names.push(element.textContent || element.getAttribute("aria-label") || "");
    }
    expect(names.slice(0, 6)).toEqual([
      "Skip to workbench",
      "New tape",
      "Save tape",
      "Library",
      "Copy link",
      "Share…",
    ]);
    await user.tab();
    expect(screen.getByRole("main")).toContainElement(document.activeElement as HTMLElement);
  });

  it("copies the link with one click and confirms politely", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<App />);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    await addTrack(user);
    await waitFor(() => expect(bar().getByRole("button", { name: "Copy link" })).toBeEnabled());

    await user.click(bar().getByRole("button", { name: "Copy link" }));

    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toMatch(/#s=/);
    expect(bar().getByRole("status")).toHaveTextContent("Copied!");
    expect(bar().getByRole("status")).toHaveAttribute("aria-live", "polite");
    await waitFor(() => expect(bar().getByRole("status")).toBeEmptyDOMElement(), {
      timeout: COPIED_RESET_MS + 1500,
    });
  });

  it("disables Copy with the reason on an empty tape, and still opens the modal from Share…", async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(bar().getByRole("button", { name: "Copy link" })).toBeDisabled();
    expect(bar().getByRole("button", { name: "Copy link" })).toHaveAccessibleDescription(
      "Add a track to Side A to share the tape.",
    );
    expect(bar().getByText("Add a track to share")).toBeInTheDocument();

    await user.click(bar().getByRole("button", { name: "Share…" }));
    expect(await screen.findByRole("dialog", { name: "Share" })).toBeInTheDocument();
  });

  it("gives focus back to Share… when the modal closes", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addTrack(user);
    const share = bar().getByRole("button", { name: "Share…" });
    await user.click(share);
    await screen.findByRole("dialog", { name: "Share" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(share).toHaveFocus();
  });

  it("asks for the contact to be fixed, and blocks Copy, while the contact form is not valid", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addTrack(user);
    await user.click(bar().getByRole("button", { name: "Share…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Share" }));
    await user.type(dialog.getByRole("textbox", { name: "Email" }), "not-an-email");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    expect(bar().getByText("Fix the contact info")).toBeInTheDocument();
    expect(bar().getByRole("button", { name: "Copy link" })).toBeDisabled();
  });
});

describe("App: share bar on mobile", () => {
  beforeEach(() => {
    mockViewport(VIEWPORT.mobile);
  });

  it("is a strip with the LED, the size and Copy only, and Share stays in the bottom bar", async () => {
    const user = userEvent.setup();
    render(<App />);
    await addTrack(user);
    await waitFor(() => expect(screen.getAllByRole("group", { name: "Share size" })).toHaveLength(1));

    expect(screen.getByRole("region", { name: "Share bar" })).toHaveAttribute("data-variant", "mobile");
    expect(bar().getByText("Ready to share")).toBeInTheDocument();
    expect(bar().getByRole("button", { name: "Copy link" })).toBeEnabled();
    expect(bar().queryByRole("button", { name: /^Share/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId("share-bar-url")).not.toBeInTheDocument();

    const bottom = within(screen.getByRole("navigation", { name: "Cassette" }));
    expect(screen.getAllByRole("button", { name: /^Share/ })).toHaveLength(1);
    await user.click(bottom.getByRole("button", { name: "Share" }));
    await screen.findByRole("dialog", { name: "Share" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(bottom.getByRole("button", { name: "Share" })).toHaveFocus();
  });

  it("switches from the strip to the full bar when the screen widens", () => {
    const viewport = mockViewport(VIEWPORT.mobile);
    render(<App />);
    expect(screen.getByRole("region", { name: "Share bar" })).toHaveAttribute("data-variant", "mobile");
    act(() => viewport.setWidth(VIEWPORT.desktop));
    expect(screen.getByRole("region", { name: "Share bar" })).toHaveAttribute("data-variant", "bar");
    expect(bar().getByRole("button", { name: "Share…" })).toBeInTheDocument();
  });
});
