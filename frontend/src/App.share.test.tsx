import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { compressToEncodedURIComponent } from "lz-string";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as resolveApi from "./api/resolve";
import * as searchApi from "./api/search";
import App from "./App";
import { INVALID_SHARE_MESSAGE } from "./components/SharedTapeCard";
import { openLibrary, selectStudioSection, selectTab } from "./test/console";
import { makeDesign, makeMixtape, makeTrack } from "./test/fixtures";
import { encodeShareUrl, type ShareableTape } from "./share/payload";
import { saveTape } from "./storage/tapes";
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

const track = (id: string, title = `Song ${id}`, duration_sec = 200) =>
  makeTrack({ track_id: `dz_${id}`, title, duration_sec });

const sideA = () => within(screen.getByRole("list", { name: /side a tracklist/i }));

function sharedTape(overrides: Partial<ShareableTape> = {}): ShareableTape {
  return {
    format: "C-90",
    side_a: [{ track_id: "dz_1" }, { track_id: "dz_2" }],
    side_b: [{ track_id: "dz_8", explainability_note: "", origin: "catalog" }],
    design: makeDesign({ j_card: { title: "Road trip", typography: "marker", ink: "blue" }, shell: "neon" }),
    ...overrides,
  };
}

/** The `#s=…` fragment of a share link for `tape`. */
function shareHash(tape: ShareableTape = sharedTape(), contact?: unknown): string {
  const result = encodeShareUrl(tape, contact, "http://localhost:3000/");
  if (!result.ok) throw new Error(`test tape not encodable: ${result.reason}`);
  return result.url.slice(result.url.indexOf("#"));
}

function openWith(hash: string) {
  window.history.replaceState(null, "", `/${hash}`);
}

async function addToSideA(user: ReturnType<typeof userEvent.setup>, results: Track[]) {
  await selectTab("Side A", user);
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

const allTracks = () => [track("1", "One"), track("2", "Two"), track("8", "Eight")];

beforeEach(() => {
  searchMock.mockReset();
  resolveMock.mockReset();
  resolveMock.mockImplementation(async (ids) => allTracks().filter((t) => ids.includes(t.track_id)));
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("App: opening a share link", () => {
  it("shows a Shared tape card with the title, format and counts, and nothing else changes", async () => {
    openWith(shareHash());
    render(<App />);

    const card = await screen.findByRole("region", { name: "Shared tape" });
    expect(within(card).getByText("Road trip")).toBeInTheDocument();
    expect(within(card).getByText(/C-90 · Side A: 2 tracks · Side B: 1 track$/)).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Open" })).toBeEnabled();
    expect(within(card).getByRole("button", { name: "Dismiss" })).toBeEnabled();
    // Showing the card does not touch the tape or call the backend.
    expect(screen.queryByRole("list", { name: /side a tracklist/i })).not.toBeInTheDocument();
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("says there is no Side B and uses a placeholder title when the tape has neither", async () => {
    openWith(shareHash(sharedTape({ side_b: [], design: makeDesign() })));
    render(<App />);
    const card = await screen.findByRole("region", { name: "Shared tape" });
    expect(within(card).getByText("Untitled tape")).toBeInTheDocument();
    expect(within(card).getByText(/Side A: 2 tracks · No Side B/)).toBeInTheDocument();
  });

  it("removes the fragment from the address and never logs it", async () => {
    const hash = shareHash();
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const replace = vi.spyOn(window.history, "replaceState");
    openWith(hash);
    replace.mockClear();

    render(<App />);
    await screen.findByRole("region", { name: "Shared tape" });

    expect(window.location.hash).toBe("");
    expect(window.location.href).not.toContain("#s=");
    expect(replace).toHaveBeenCalledTimes(1);
    expect(String(replace.mock.calls[0][2])).not.toContain("#");
    const value = hash.slice(3);
    for (const spy of logs) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(value);
    }
  });

  it("opens the tape: format, design and tracks, with a new unsaved tape", async () => {
    const user = userEvent.setup();
    openWith(shareHash());
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Open" }));

    expect(await screen.findByText(/Tape opened/)).toBeInTheDocument();
    expect(resolveMock).toHaveBeenCalledTimes(1);
    expect(resolveMock.mock.calls[0][0]).toEqual(["dz_1", "dz_2", "dz_8"]);
    expect(sideA().getByText("One", { selector: "p" })).toBeInTheDocument();
    expect(sideA().getByText("Two", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /c-90/i })).toBeChecked();
    await selectTab("Side B", user);
    expect(
      within(screen.getByRole("list", { name: "Side B tracklist" })).getByText("Eight", { selector: "p" }),
    ).toBeInTheDocument();
    await selectTab("Studio", user);
    expect(screen.getByRole("radio", { name: /neon/i })).toBeChecked();
    await selectStudioSection("Text", user);
    expect(screen.getByRole("textbox", { name: "J-Card title" })).toHaveValue("Road trip");
    // Not saved: no open tape, and nothing in the list.
    const library = await openLibrary(user);
    expect(library.queryByText("(open)")).not.toBeInTheDocument();
    expect(library.getByText("No saved tapes yet.")).toBeInTheDocument();
  });

  it("marks tracks that cannot be resolved as unavailable placeholders, and keeps their slot", async () => {
    resolveMock.mockResolvedValue([track("1", "One")]);
    const user = userEvent.setup();
    openWith(shareHash());
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Open" }));

    await screen.findByText(/2 tracks couldn't be loaded and are marked unavailable/);
    const items = sideA().getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[1]).getByText("Unavailable track", { selector: "p" })).toBeInTheDocument();
    expect(within(items[1]).getByText("dz_2", { selector: "p" })).toBeInTheDocument();
  });

  it("uses cached metadata for tracks the backend does not return", async () => {
    await saveTape(makeMixtape({ side_a: [{ track_id: "dz_1" }, { track_id: "dz_2" }] }), [
      track("1", "Cached one"),
      track("2", "Cached two"),
    ]);
    resolveMock.mockResolvedValue([]);
    const user = userEvent.setup();
    openWith(shareHash(sharedTape({ side_b: [] })));
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Open" }));

    await screen.findByText(/Shared tape opened/);
    expect(sideA().getByText("Cached one", { selector: "p" })).toBeInTheDocument();
    expect(sideA().getAllByText("Unavailable")).toHaveLength(2);
  });

  it("saves the opened tape as a new record with Save tape", async () => {
    const user = userEvent.setup();
    openWith(shareHash());
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Open" }));
    await screen.findByText(/Tape opened/);

    await user.click(screen.getByRole("button", { name: "Save tape" }));

    await screen.findByText("Tape saved on this device.");
    await openLibrary(user);
    const list = within(await screen.findByRole("list", { name: /saved tapes list/i }));
    expect(list.getAllByRole("listitem")).toHaveLength(1);
    expect(list.getByText("Road trip", { selector: "p" })).toBeInTheDocument();
    expect(list.getByText(/C-90 · Side A: 2 tracks · Side B: 1 track/)).toBeInTheDocument();
  });

  it("does not save by itself", async () => {
    const user = userEvent.setup();
    openWith(shareHash());
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Open" }));
    await screen.findByText(/Tape opened/);
    expect((await openLibrary(user)).getByText("No saved tapes yet.")).toBeInTheDocument();
  });

  it("dismisses the card and leaves the tape as it was", async () => {
    const user = userEvent.setup();
    openWith(shareHash());
    render(<App />);
    await addToSideA(user, [track("5", "Mine")]);

    await user.click(await screen.findByRole("button", { name: "Dismiss" }));

    expect(screen.queryByRole("region", { name: "Shared tape" })).not.toBeInTheDocument();
    expect(sideA().getByText("Mine", { selector: "p" })).toBeInTheDocument();
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("keeps the card after Open, without the Open button, until it is dismissed", async () => {
    const user = userEvent.setup();
    openWith(shareHash());
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Open" }));
    await screen.findByText(/Tape opened/);

    const card = screen.getByRole("region", { name: "Shared tape" });
    expect(within(card).queryByRole("button", { name: "Open" })).not.toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("region", { name: "Shared tape" })).not.toBeInTheDocument();
  });
});

describe("App: Open with unsaved changes", () => {
  it("asks first and keeps the tape on Cancel", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    openWith(shareHash());
    render(<App />);
    await addToSideA(user, [track("5", "Mine")]);

    await user.click(await screen.findByRole("button", { name: "Open" }));

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(sideA().getByText("Mine", { selector: "p" })).toBeInTheDocument();
    expect(resolveMock).not.toHaveBeenCalled();
    // The card stays so the user can still decide.
    expect(screen.getByRole("button", { name: "Open" })).toBeEnabled();
  });

  it("replaces the tape after the user confirms", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    openWith(shareHash());
    render(<App />);
    await addToSideA(user, [track("5", "Mine")]);

    await user.click(await screen.findByRole("button", { name: "Open" }));

    await screen.findByText(/Tape opened/);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(sideA().queryByText("Mine", { selector: "p" })).not.toBeInTheDocument();
    expect(sideA().getByText("One", { selector: "p" })).toBeInTheDocument();
  });

  it("does not ask on a blank tape", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    openWith(shareHash());
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Open" }));
    await screen.findByText(/Tape opened/);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("treats a design-only edit as unsaved", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    openWith(shareHash());
    render(<App />);
    await selectTab("Studio", user);
    await user.click(screen.getByRole("radio", { name: /bone/i }));
    await user.click(await screen.findByRole("button", { name: "Open" }));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("asks again once the opened tape is edited, because it was never saved", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    openWith(shareHash());
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Open" }));
    await screen.findByText(/Tape opened/);

    await user.click(screen.getByRole("button", { name: "New tape" }));

    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe("App: links that cannot be opened", () => {
  it.each([
    ["junk", "#s=this-is-not-a-tape"],
    ["an empty value", "#s="],
    ["too long", `#s=${"A".repeat(2001)}`],
    ["bad JSON", `#s=${compressToEncodedURIComponent("{oops")}`],
    ["a wrong version", `#s=${compressToEncodedURIComponent(JSON.stringify({ v: 2, format: "C-60", a: ["dz_1"] }))}`],
    [
      "an id that is not valid",
      `#s=${compressToEncodedURIComponent(
        JSON.stringify({ v: 1, format: "C-60", a: ["nope"], d: makeDesign() }),
      )}`,
    ],
  ])("shows the error for %s, and removes the fragment", async (_name, hash) => {
    openWith(hash);
    render(<App />);

    const alert = await screen.findByRole("alert", { name: "Shared tape" });
    expect(within(alert).getByText(INVALID_SHARE_MESSAGE)).toBeInTheDocument();
    expect(INVALID_SHARE_MESSAGE).toBe("This tape can't be opened.");
    expect(window.location.hash).toBe("");
    expect(screen.queryByRole("button", { name: "Open" })).not.toBeInTheDocument();
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("can be dismissed", async () => {
    const user = userEvent.setup();
    openWith("#s=junk");
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert", { name: "Shared tape" })).not.toBeInTheDocument();
  });

  it("ignores a fragment that has no `s`", async () => {
    openWith("#something-else");
    render(<App />);
    expect(screen.queryByRole("region", { name: "Shared tape" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert", { name: "Shared tape" })).not.toBeInTheDocument();
    expect(window.location.hash).toBe("#something-else");
  });

  it("shows no card when the page has no fragment", () => {
    render(<App />);
    expect(screen.queryByRole("region", { name: "Shared tape" })).not.toBeInTheDocument();
  });
});

describe("App: share links that arrive while the app is open", () => {
  it("reads a link on hashchange and removes the fragment", async () => {
    render(<App />);
    expect(screen.queryByRole("region", { name: "Shared tape" })).not.toBeInTheDocument();

    act(() => {
      window.location.hash = shareHash();
    });

    expect(await screen.findByRole("region", { name: "Shared tape" })).toBeInTheDocument();
    await waitFor(() => expect(window.location.hash).toBe(""));
  });

  it("replaces the card, and resets Open, when a second link arrives", async () => {
    const user = userEvent.setup();
    openWith(shareHash());
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Open" }));
    await screen.findByText(/Tape opened/);

    act(() => {
      window.location.hash = shareHash(sharedTape({ design: makeDesign({ j_card: { title: "Second", typography: "marker", ink: "black" } }) }));
    });

    await screen.findByText("Second");
    const card = screen.getByRole("region", { name: "Shared tape" });
    expect(within(card).getByRole("button", { name: "Open" })).toBeInTheDocument();
    expect(within(card).queryByText(/Tape opened/)).not.toBeInTheDocument();
  });

  it("shows the error for an invalid link that arrives later", async () => {
    render(<App />);
    act(() => {
      window.location.hash = "#s=garbage";
    });
    expect(await screen.findByText(INVALID_SHARE_MESSAGE)).toBeInTheDocument();
  });
});

describe("App: contact in a shared tape", () => {
  const contact = { fn: "Ana, López; Co", email: "ana@example.com", tel: "+34 600 123 456" };

  it("shows the contact as text with a download action", async () => {
    openWith(shareHash(sharedTape(), contact));
    render(<App />);
    const card = await screen.findByRole("region", { name: "Shared tape" });

    expect(within(card).getByText("Ana, López; Co")).toBeInTheDocument();
    expect(within(card).getByText("ana@example.com")).toBeInTheDocument();
    expect(within(card).getByText("+34 600 123 456")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Download contact (.vcf)" })).toBeEnabled();
    // Text only: no links.
    expect(within(card).queryByRole("link")).not.toBeInTheDocument();
  });

  it("shows no contact section without a contact", async () => {
    openWith(shareHash());
    render(<App />);
    const card = await screen.findByRole("region", { name: "Shared tape" });
    expect(within(card).queryByText("Contact")).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: /download contact/i })).not.toBeInTheDocument();
  });

  it("renders markup in the contact as plain text", async () => {
    openWith(shareHash(sharedTape(), { fn: "<img src=x onerror=alert(1)>" }));
    const { container } = render(<App />);
    const card = await screen.findByRole("region", { name: "Shared tape" });
    expect(within(card).getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(container.querySelector("img[src='x']")).toBeNull();
  });

  it("downloads a vCard 4.0 file", async () => {
    const created: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      created.push(blob as Blob);
      return "blob:contact";
    });
    URL.revokeObjectURL = vi.fn();
    const downloads: { name: string; href: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ name: this.download, href: this.href });
    });
    const user = userEvent.setup();
    openWith(shareHash(sharedTape(), contact));
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Download contact (.vcf)" }));

    expect(downloads).toEqual([{ name: "contact.vcf", href: "blob:contact" }]);
    expect(created).toHaveLength(1);
    expect(created[0].type).toBe("text/vcard;charset=utf-8");
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(created[0]);
    });
    expect(text).toBe(
      "BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Ana\\, López\\; Co\r\nEMAIL:ana@example.com\r\nTEL:+34 600 123 456\r\nEND:VCARD\r\n",
    );
  });

  it("rejects the whole link when the contact is not valid", async () => {
    const json = JSON.stringify({
      v: 1,
      format: "C-60",
      a: ["dz_1"],
      d: makeDesign(),
      c: { fn: "Ana", email: "not-an-email" },
    });
    openWith(`#s=${compressToEncodedURIComponent(json)}`);
    render(<App />);
    expect(await screen.findByText(INVALID_SHARE_MESSAGE)).toBeInTheDocument();
  });
});
