import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as searchApi from "./api/search";
import App from "./App";
import { selectStudioSection, selectTab } from "./test/console";
import { makeTrack } from "./test/fixtures";
import type { Track } from "./types/track";

vi.mock("./api/search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api/search")>()),
  searchTracks: vi.fn(),
}));

const searchMock = vi.mocked(searchApi.searchTracks);

const track = (id: string, duration_sec: number, title = `Song ${id}`) =>
  makeTrack({ track_id: `dz_${id}`, title, duration_sec });

async function search(results: Track[]) {
  searchMock.mockResolvedValue(results);
  fireEvent.change(screen.getByRole("searchbox", { name: /search songs/i }), {
    target: { value: "query" },
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
}

const results = () => within(screen.getByRole("list", { name: /search results/i }));
const sideA = () => within(screen.getByRole("list", { name: /side a tracklist/i }));

beforeEach(() => {
  vi.useFakeTimers();
  searchMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("App", () => {
  it("renders the heading, an empty Side A and a full C-60 capacity bar", () => {
    render(<App />);
    expect(screen.getByRole("heading", { name: "Cassette" })).toBeInTheDocument();
    expect(screen.getByText(/side a is empty/i)).toBeInTheDocument();
    expect(screen.getByText("00:00 / 30:00")).toBeInTheDocument();
    expect(screen.getByText("30:00 left")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /c-60/i })).toBeChecked();
  });

  it("adds a result to Side A and updates capacity", async () => {
    render(<App />);
    await search([track("1", 224, "Around the World")]);

    fireEvent.click(results().getByRole("button", { name: /add around the world to side a/i }));

    expect(sideA().getByText("Around the World", { selector: "p" })).toBeInTheDocument();
    expect(sideA().getByText("via Deezer")).toBeInTheDocument();
    expect(sideA().getByText("3:44")).toBeInTheDocument();
    expect(screen.getByText("03:44 / 30:00")).toBeInTheDocument();
    expect(screen.getByText("26:16 left")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: /capacity/i })).toHaveAttribute(
      "aria-valuenow",
      "224",
    );
  });

  it("disables the add button with a reason for tracks already on the tape", async () => {
    render(<App />);
    await search([track("1", 224)]);
    fireEvent.click(results().getByRole("button", { name: /add/i }));

    const button = results().getByRole("button", { name: /add/i });
    expect(button).toBeDisabled();
    expect(results().getByText("Already on this tape")).toBeInTheDocument();
  });

  it("disables the add button with a reason for tracks that do not fit", async () => {
    render(<App />);
    await search([track("1", 1700, "Long one"), track("2", 200, "Too long")]);
    fireEvent.click(results().getByRole("button", { name: /add long one/i }));

    expect(results().getByRole("button", { name: /add too long/i })).toBeDisabled();
    expect(results().getByText("Doesn't fit: only 01:40 left")).toBeInTheDocument();
  });

  it("removes a track from Side A", async () => {
    render(<App />);
    await search([track("1", 224, "Around the World")]);
    fireEvent.click(results().getByRole("button", { name: /add/i }));

    fireEvent.click(sideA().getByRole("button", { name: /remove around the world/i }));

    expect(screen.getByText(/side a is empty/i)).toBeInTheDocument();
    expect(screen.getByText("00:00 / 30:00")).toBeInTheDocument();
  });

  it("switches to C-90 and lets longer tracks in", async () => {
    render(<App />);
    await search([track("1", 1900, "Epic")]);
    expect(results().getByRole("button", { name: /add epic/i })).toBeDisabled();

    fireEvent.click(screen.getByRole("radio", { name: /c-90/i }));

    expect(screen.getByText("00:00 / 45:00")).toBeInTheDocument();
    expect(results().getByRole("button", { name: /add epic/i })).toBeEnabled();
  });

  it("disables a shorter format that Side A would overflow, with a reason", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("radio", { name: /c-90/i }));
    await search([track("1", 1900, "Epic")]);
    fireEvent.click(results().getByRole("button", { name: /add epic/i }));

    const c60 = screen.getByRole("radio", { name: /c-60/i });
    expect(c60).toBeDisabled();
    expect(screen.getByText("Side A is 31:40, over the 30:00 limit")).toBeInTheDocument();
    expect(c60).toHaveAccessibleDescription("Side A is 31:40, over the 30:00 limit");
    expect(screen.getByRole("radio", { name: /c-90/i })).toBeChecked();
  });

  it("reorders Side A with the keyboard and keeps the capacity unchanged", async () => {
    // jsdom has no layout. Stack the rows so dnd-kit can tell them apart.
    const originalRect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this.tagName === "LI" && this.parentElement?.tagName === "OL") {
        const top = Array.from(this.parentElement.children).indexOf(this) * 50;
        return new DOMRect(0, top, 300, 50);
      }
      return originalRect.call(this);
    };
    try {
      render(<App />);
      await search([track("1", 100, "First"), track("2", 200, "Second")]);
      fireEvent.click(results().getByRole("button", { name: /add first/i }));
      fireEvent.click(results().getByRole("button", { name: /add second/i }));
      const order = () =>
        sideA()
          .getAllByRole("listitem")
          .map((item) => within(item).getByText(/^(First|Second)$/, { selector: "p" }).textContent);
      expect(order()).toEqual(["First", "Second"]);

      const handle = screen.getByRole("button", { name: /reorder first/i });
      handle.focus();
      // dnd-kit attaches its document key listener on a timer, so let it run.
      const tick = () => act(async () => void (await vi.advanceTimersByTimeAsync(1)));
      fireEvent.keyDown(handle, { code: "Space", key: " " });
      await tick();
      fireEvent.keyDown(document, { code: "ArrowDown", key: "ArrowDown" });
      await tick();
      fireEvent.keyDown(document, { code: "Space", key: " " });
      await tick();

      expect(order()).toEqual(["Second", "First"]);
      expect(screen.getByText("05:00 / 30:00")).toBeInTheDocument();
    } finally {
      Element.prototype.getBoundingClientRect = originalRect;
    }
  });
});

describe("App studio", () => {
  it("renders a labelled Studio region with the shell selector and preview", async () => {
    render(<App />);
    await selectTab("Studio");
    const section = screen.getByRole("region", { name: "Studio" });
    expect(within(section).getByRole("radio", { name: "Clear plastic 90s" })).toBeChecked();
    expect(within(section).getByText(/Clear plastic 90s shell/)).toBeInTheDocument();
  });

  it("changing the shell updates the preview and leaves the tape untouched", async () => {
    render(<App />);
    await selectTab("Studio");
    const section = within(screen.getByRole("region", { name: "Studio" }));
    fireEvent.click(section.getByRole("radio", { name: "Gold Edition" }));
    expect(section.getByText(/Gold Edition shell/)).toBeInTheDocument();
    expect(screen.getByText(/side a is empty/i)).toBeInTheDocument();
  });
});

describe("App label editors", () => {
  it("editing the sticker and the J-Card updates the previews", async () => {
    render(<App />);
    await selectTab("Studio");
    await selectStudioSection("Text");
    const section = within(screen.getByRole("region", { name: "Studio" }));
    fireEvent.change(section.getByRole("textbox", { name: "Sticker text" }), {
      target: { value: "Side A" },
    });
    fireEvent.change(section.getByRole("textbox", { name: "J-Card title" }), {
      target: { value: "Road trip" },
    });
    expect(section.getByText(/reads: Side A/)).toBeInTheDocument();
    expect(section.getByText("Road trip")).toBeInTheDocument();
  });
});

describe("App dedication", () => {
  it("shows the dedication in the back case preview", async () => {
    render(<App />);
    await selectTab("Studio");
    await selectStudioSection("Text");
    const section = within(screen.getByRole("region", { name: "Studio" }));
    fireEvent.change(section.getByRole("textbox", { name: "Dedication" }), {
      target: { value: "For Ana\nlove, D" },
    });
    expect(section.getByTestId("dedication-text").textContent).toBe("For Ana\nlove, D");
  });
});
