import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as searchApi from "../api/search";
import { makeTrack } from "../test/fixtures";
import type { Track } from "../types/track";
import {
  NO_RESULTS_MESSAGE,
  SEARCH_UNAVAILABLE_MESSAGE,
  TrackSearch,
} from "./TrackSearch";

vi.mock("../api/search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/search")>()),
  searchTracks: vi.fn(),
}));

const searchMock = vi.mocked(searchApi.searchTracks);

function typeQuery(value: string) {
  fireEvent.change(screen.getByRole("searchbox", { name: /search songs/i }), {
    target: { value },
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  searchMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("TrackSearch results", () => {
  it("renders title, artist, badge and m:ss duration", async () => {
    searchMock.mockResolvedValue([makeTrack({ duration_sec: 224 })]);
    render(<TrackSearch onAdd={vi.fn()} />);

    typeQuery("daft");
    await advance(300);

    expect(screen.getByText("Harder, Better, Faster, Stronger", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("Daft Punk")).toBeInTheDocument();
    expect(screen.getByText("via Deezer")).toBeInTheDocument();
    expect(screen.getByText("3:44")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /album art/i })).toHaveAttribute(
      "src",
      expect.stringContaining("dzcdn.net"),
    );
  });

  it("makes the scrollable results list focusable, so the keyboard can scroll it", async () => {
    searchMock.mockResolvedValue([makeTrack()]);
    render(<TrackSearch onAdd={vi.fn()} />);

    typeQuery("daft");
    await advance(300);

    expect(screen.getByRole("list", { name: "Search results" })).toHaveAttribute("tabindex", "0");
  });

  it("marks only the results that have mood data", async () => {
    searchMock.mockResolvedValue([
      makeTrack({ track_id: "dz_1", title: "With", audio_features: { energy: 0.5, valence: 0.4, tempo: 120 } }),
      makeTrack({ track_id: "dz_2", title: "Without", audio_features: null }),
    ]);
    render(<TrackSearch onAdd={vi.fn()} />);

    typeQuery("song");
    await advance(300);

    const [withData, withoutData] = within(screen.getByRole("list", { name: "Search results" })).getAllByRole(
      "listitem",
    );
    expect(within(withData).getByText("Mood data")).toBeInTheDocument();
    expect(within(withData).getByText("Has mood data")).toBeInTheDocument();
    expect(within(withData).getByText("via Deezer")).toBeInTheDocument();
    expect(within(withoutData).queryByText("Mood data")).not.toBeInTheDocument();
    expect(within(withoutData).queryByText("Has mood data")).not.toBeInTheDocument();
  });

  it("shows a placeholder when album_art_url is null", async () => {
    searchMock.mockResolvedValue([makeTrack({ album_art_url: null })]);
    render(<TrackSearch onAdd={vi.fn()} />);

    typeQuery("daft");
    await advance(300);

    expect(screen.getByTestId("album-art-placeholder")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("calls onAdd with the track from the 'Add to Side A' button", async () => {
    const track = makeTrack();
    const onAdd = vi.fn<(t: Track) => void>();
    searchMock.mockResolvedValue([track]);
    render(<TrackSearch onAdd={onAdd} />);

    typeQuery("daft");
    await advance(300);
    fireEvent.click(screen.getByRole("button", { name: /add .* to side a/i }));

    expect(onAdd).toHaveBeenCalledWith(track);
  });

  it("shows a loading state while the request is pending", async () => {
    searchMock.mockReturnValue(new Promise(() => {}));
    render(<TrackSearch onAdd={vi.fn()} />);

    typeQuery("daft");
    await advance(300);

    expect(screen.getByRole("status")).toHaveTextContent(/searching/i);
  });
});

describe("TrackSearch states", () => {
  it("shows a neutral message when the search is unavailable", async () => {
    searchMock.mockRejectedValue(new searchApi.SearchUnavailableError("HTTP 500 raw detail"));
    render(<TrackSearch onAdd={vi.fn()} />);

    typeQuery("daft");
    await advance(300);

    expect(screen.getByRole("status")).toHaveTextContent(SEARCH_UNAVAILABLE_MESSAGE);
    expect(screen.queryByText(/raw detail/)).not.toBeInTheDocument();
  });

  it("shows 'No playable tracks found' for an empty result", async () => {
    searchMock.mockResolvedValue([]);
    render(<TrackSearch onAdd={vi.fn()} />);

    typeQuery("zzzz");
    await advance(300);

    expect(screen.getByRole("status")).toHaveTextContent(NO_RESULTS_MESSAGE);
  });
});

describe("TrackSearch debounce and abort", () => {
  it("waits ~300ms and sends one request for rapid typing", async () => {
    searchMock.mockResolvedValue([]);
    render(<TrackSearch onAdd={vi.fn()} />);

    typeQuery("d");
    await advance(200);
    typeQuery("da");
    await advance(200);
    typeQuery("daft");
    await advance(299);
    expect(searchMock).not.toHaveBeenCalled();

    await advance(1);
    expect(searchMock).toHaveBeenCalledTimes(1);
    expect(searchMock.mock.calls[0][0]).toBe("daft");
  });

  it("trims the query and skips empty or whitespace-only input", async () => {
    searchMock.mockResolvedValue([]);
    render(<TrackSearch onAdd={vi.fn()} />);

    typeQuery("   ");
    await advance(1000);
    expect(searchMock).not.toHaveBeenCalled();

    typeQuery("  daft  ");
    await advance(300);
    expect(searchMock).toHaveBeenCalledTimes(1);
    expect(searchMock.mock.calls[0][0]).toBe("daft");
  });

  it("aborts the in-flight request when the query changes and ignores its late result", async () => {
    let resolveFirst: (tracks: Track[]) => void = () => {};
    searchMock.mockImplementationOnce(
      () => new Promise<Track[]>((resolve) => (resolveFirst = resolve)),
    );
    searchMock.mockResolvedValueOnce([makeTrack({ track_id: "dz_2", title: "Fresh result" })]);
    render(<TrackSearch onAdd={vi.fn()} />);

    typeQuery("da");
    await advance(300);
    const firstSignal = searchMock.mock.calls[0][1]?.signal;
    expect(firstSignal?.aborted).toBe(false);

    typeQuery("daft");
    expect(firstSignal?.aborted).toBe(true);
    await advance(300);
    expect(screen.getByText("Fresh result", { selector: "p" })).toBeInTheDocument();

    await act(async () => {
      resolveFirst([makeTrack({ track_id: "dz_1", title: "Stale result" })]);
    });
    expect(screen.queryByText("Stale result", { selector: "p" })).not.toBeInTheDocument();
    expect(screen.getByText("Fresh result", { selector: "p" })).toBeInTheDocument();
  });

  it("drops previous results and shows loading as soon as the query changes", async () => {
    searchMock.mockResolvedValueOnce([makeTrack({ track_id: "dz_1", title: "Old result" })]);
    searchMock.mockReturnValueOnce(new Promise(() => {}));
    render(<TrackSearch onAdd={vi.fn()} />);

    typeQuery("da");
    await advance(300);
    expect(screen.getByRole("button", { name: /add old result/i })).toBeInTheDocument();

    typeQuery("daft");
    // Still inside the debounce window: no new request yet.
    expect(searchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Old result", { selector: "p" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /add/i })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/searching/i);
  });

  it("aborts and returns to idle when the input is cleared", async () => {
    searchMock.mockReturnValue(new Promise(() => {}));
    render(<TrackSearch onAdd={vi.fn()} />);

    typeQuery("daft");
    await advance(300);
    const signal = searchMock.mock.calls[0][1]?.signal;

    typeQuery("");
    expect(signal?.aborted).toBe(true);
    expect(within(screen.getByRole("status")).queryByText(/searching/i)).not.toBeInTheDocument();
  });
});
