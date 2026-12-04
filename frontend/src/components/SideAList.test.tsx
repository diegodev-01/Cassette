import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTrack } from "../test/fixtures";
import { SideAList } from "./SideAList";

const tracks = ["1", "2", "3"].map((id) =>
  makeTrack({ track_id: `dz_${id}`, title: `Song ${id}`, duration_sec: 200 }),
);

// jsdom has no layout, so every rect is empty and dnd-kit cannot tell rows
// apart. Give each row a 50px-tall box stacked by its position in the list.
const ROW_HEIGHT = 50;
let originalRect: typeof Element.prototype.getBoundingClientRect;

beforeEach(() => {
  originalRect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.tagName === "LI" && this.parentElement) {
      const top = Array.from(this.parentElement.children).indexOf(this) * ROW_HEIGHT;
      return new DOMRect(0, top, 300, ROW_HEIGHT);
    }
    return originalRect.call(this);
  };
});

afterEach(() => {
  Element.prototype.getBoundingClientRect = originalRect;
});

function rowTitles() {
  return within(screen.getByRole("list", { name: /side a tracklist/i }))
    .getAllByRole("listitem")
    .map((item) => within(item).getByText(/^Song \d$/, { selector: "p" }).textContent);
}

describe("SideAList: mood data badge", () => {
  it("marks only the tracks that have audio_features", () => {
    const list = [
      makeTrack({ track_id: "dz_1", title: "Song 1", audio_features: { energy: 0.5, valence: 0.4, tempo: 120 } }),
      makeTrack({ track_id: "dz_2", title: "Song 2", audio_features: null }),
    ];
    render(<SideAList tracks={list} onRemove={vi.fn()} onReorder={vi.fn()} />);
    const [first, second] = within(screen.getByRole("list", { name: /side a tracklist/i })).getAllByRole(
      "listitem",
    );
    expect(within(first).getByText("Mood data")).toBeInTheDocument();
    expect(within(first).getByText("Has mood data")).toBeInTheDocument();
    expect(within(second).queryByText("Mood data")).not.toBeInTheDocument();
    expect(within(second).queryByText("Has mood data")).not.toBeInTheDocument();
  });
});

describe("SideAList", () => {
  it("renders a labelled reorder handle and a remove button per track", () => {
    render(<SideAList tracks={tracks} onRemove={vi.fn()} onReorder={vi.fn()} />);
    expect(screen.getAllByRole("button", { name: /^reorder song/i })).toHaveLength(3);
    expect(screen.getAllByRole("button", { name: /^remove song/i })).toHaveLength(3);
  });

  it("calls onRemove with the track_id", () => {
    const onRemove = vi.fn();
    render(<SideAList tracks={tracks} onRemove={onRemove} onReorder={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /remove song 2/i }));
    expect(onRemove).toHaveBeenCalledWith("dz_2");
  });

  it("reorders with the keyboard: Tab to the handle, Space to lift, ArrowDown to move, Space to drop", async () => {
    const user = userEvent.setup();
    const onReorder = vi.fn();
    render(<SideAList tracks={tracks} onRemove={vi.fn()} onReorder={onReorder} />);

    await user.tab();
    expect(screen.getByRole("button", { name: /reorder song 1/i })).toHaveFocus();
    await user.keyboard(" ");
    await user.keyboard("{ArrowDown}");
    await user.keyboard(" ");

    await waitFor(() => expect(onReorder).toHaveBeenCalledTimes(1));
    expect(onReorder).toHaveBeenCalledWith(0, 1);
  });

  it("reorders with the keyboard: ArrowUp moves a track up", async () => {
    const user = userEvent.setup();
    const onReorder = vi.fn();
    render(<SideAList tracks={tracks} onRemove={vi.fn()} onReorder={onReorder} />);

    act(() => screen.getByRole("button", { name: /reorder song 3/i }).focus());
    await user.keyboard(" ");
    await user.keyboard("{ArrowUp}");
    await user.keyboard(" ");

    await waitFor(() => expect(onReorder).toHaveBeenCalledTimes(1));
    expect(onReorder).toHaveBeenCalledWith(2, 1);
  });

  it("does not call onReorder when the drag is cancelled with Escape", async () => {
    const user = userEvent.setup();
    const onReorder = vi.fn();
    render(<SideAList tracks={tracks} onRemove={vi.fn()} onReorder={onReorder} />);

    act(() => screen.getByRole("button", { name: /reorder song 1/i }).focus());
    await user.keyboard(" ");
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Escape}");

    expect(onReorder).not.toHaveBeenCalled();
    expect(rowTitles()).toEqual(["Song 1", "Song 2", "Song 3"]);
  });

  it("removes a track with the keyboard: Tab to its remove button, then Enter", async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    render(<SideAList tracks={tracks} onRemove={onRemove} onReorder={vi.fn()} />);

    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: /remove song 1/i })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onRemove).toHaveBeenCalledWith("dz_1");
  });
});
