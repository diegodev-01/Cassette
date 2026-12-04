import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useReducer } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as sideBApi from "../api/sideB";
import { placeholderTrack } from "../domain/trackMeta";
import { SIDE_B_REASON_MESSAGES } from "../lib/sideBMessages";
import { initialTapeState, tapeReducer, type TapeState } from "../state/tapeReducer";
import { makeTrack } from "../test/fixtures";
import type { SideBEntry, SideBReason } from "../types/sideB";
import type { Track } from "../types/track";
import { SideBPanel } from "./SideBPanel";

vi.mock("../api/sideB", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/sideB")>()),
  recommendSideB: vi.fn(),
}));

const recommendMock = vi.mocked(sideBApi.recommendSideB);

const track = (id: string, overrides: Partial<Track> = {}) =>
  makeTrack({ track_id: `dz_${id}`, title: `Song ${id}`, artist: `Artist ${id}`, ...overrides });

const entry = (id: string, note = `Because of ${id}.`, overrides: Partial<Track> = {}): SideBEntry => ({
  track: track(id, overrides),
  explainability_note: note,
});

function Harness({ initial = {} }: { initial?: Partial<TapeState> }) {
  const [state, dispatch] = useReducer(tapeReducer, { ...initialTapeState, ...initial });
  return (
    <>
      <button onClick={() => dispatch({ type: "addTrack", track: track("9") })}>add track</button>
      <button onClick={() => dispatch({ type: "setFormat", format: "C-90" })}>use C-90</button>
      <output aria-label="state">{state.format}</output>
      <SideBPanel
        format={state.format}
        sideA={state.sideA}
        sideB={state.sideB}
        onGenerated={(entries) => dispatch({ type: "setSideB", entries })}
        onClear={() => dispatch({ type: "clearSideB" })}
      />
    </>
  );
}

const generate = () => screen.getByRole("button", { name: "Generate Side B" });
const withSideA = (...tracks: Track[]): Partial<TapeState> => ({ sideA: tracks });

beforeEach(() => {
  recommendMock.mockReset();
});

describe("SideBPanel: intent selector", () => {
  it("is a fieldset of native radios with the three intents and a description each", () => {
    render(<Harness />);
    expect(screen.getByRole("group", { name: "Side B intent" }).tagName).toBe("FIELDSET");

    for (const [name, description] of [
      ["Same Vibe", /mood close to your side a/i],
      ["Deep Cut Discovery", /artists that are not on your side a/i],
      ["Plot Twist", /flips the mood/i],
    ] as const) {
      const radio = screen.getByRole("radio", { name }) as HTMLInputElement;
      expect(radio.type).toBe("radio");
      expect(radio).toHaveAccessibleDescription(description);
    }
  });

  it("defaults to Same Vibe and lets the user pick another", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.getByRole("radio", { name: "Same Vibe" })).toBeChecked();

    await user.click(screen.getByRole("radio", { name: "Plot Twist" }));
    expect(screen.getByRole("radio", { name: "Plot Twist" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Same Vibe" })).not.toBeChecked();
  });
});

describe("SideBPanel: generating", () => {
  it("is disabled while Side A is empty, with a hint", () => {
    render(<Harness />);
    expect(generate()).toBeDisabled();
    expect(generate()).toHaveAccessibleDescription(/add a track to side a/i);
  });

  it("is disabled when Side A holds only placeholders", () => {
    render(<Harness initial={withSideA(placeholderTrack("dz_7"))} />);
    expect(generate()).toBeDisabled();
  });

  it("is enabled once Side A has a track", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "add track" }));
    expect(generate()).toBeEnabled();
  });

  it("is disabled while a request is in flight and enabled again afterwards", async () => {
    let finish!: (value: sideBApi.RecommendSideBResponse) => void;
    recommendMock.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"))} />);

    await user.click(generate());

    expect(generate()).toBeDisabled();
    expect(generate()).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("Generating Side B…")).toBeInTheDocument();
    await user.click(generate());
    expect(recommendMock).toHaveBeenCalledTimes(1);

    finish({ side_b_tracks: [entry("2")], reason: null, profile_match: { matched: 1, ignored: 0 } });
    expect(await screen.findByRole("list", { name: "Side B tracklist" })).toBeInTheDocument();
    expect(generate()).toBeEnabled();
    expect(screen.queryByText("Generating Side B…")).not.toBeInTheDocument();
  });

  it("sends Side A, the selected intent and the capacity of the format", async () => {
    recommendMock.mockResolvedValue({ side_b_tracks: [entry("2")], reason: null, profile_match: { matched: 1, ignored: 0 } });
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"), track("5"))} />);

    await user.click(screen.getByRole("radio", { name: "Deep Cut Discovery" }));
    await user.click(generate());

    expect(recommendMock).toHaveBeenCalledTimes(1);
    const [body, options] = recommendMock.mock.calls[0];
    expect(body.side_a_tracks.map((t) => t.track_id)).toEqual(["dz_1", "dz_5"]);
    expect(body.intent).toBe("DEEP_CUT_DISCOVERY");
    expect(body.max_side_sec).toBe(1800);
    expect(options?.signal).toBeInstanceOf(AbortSignal);

    await user.click(screen.getByRole("button", { name: "use C-90" }));
    await user.click(generate());
    expect(recommendMock.mock.calls[1][0].max_side_sec).toBe(2700);
  });

  it("leaves placeholders out of the request", async () => {
    recommendMock.mockResolvedValue({ side_b_tracks: [entry("2")], reason: null, profile_match: { matched: 1, ignored: 0 } });
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"), placeholderTrack("dz_7"))} />);

    await user.click(generate());

    expect(recommendMock.mock.calls[0][0].side_a_tracks.map((t) => t.track_id)).toEqual(["dz_1"]);
  });

  it("shows each entry with title, artist, badge, duration, note and a capacity bar", async () => {
    recommendMock.mockResolvedValue({
      side_b_tracks: [
        entry("2", "Similar mood to your Side A. Smooth transition from 120 to 124 BPM.", {
          source: "iTunes",
          source_badge: "via iTunes",
          duration_sec: 245,
        }),
        entry("3", "Flips the mood from valence 0.8 to 0.2.", { duration_sec: 300 }),
      ],
      reason: null,
      profile_match: { matched: 1, ignored: 0 },
    });
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"))} />);

    await user.click(generate());

    const list = within(await screen.findByRole("list", { name: "Side B tracklist" }));
    const rows = list.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("Song 2")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Artist 2")).toBeInTheDocument();
    expect(within(rows[0]).getByText("via iTunes")).toBeInTheDocument();
    expect(within(rows[0]).getByText("4:05")).toBeInTheDocument();
    expect(
      within(rows[0]).getByText("Similar mood to your Side A. Smooth transition from 120 to 124 BPM."),
    ).toBeInTheDocument();
    expect(within(rows[1]).getByText("Flips the mood from valence 0.8 to 0.2.")).toBeInTheDocument();

    const bar = screen.getByRole("progressbar", { name: "Side B capacity" });
    expect(bar).toHaveAttribute("aria-valuenow", "545");
    expect(bar).toHaveAttribute("aria-valuemax", "1800");
    expect(screen.getByText("09:05 / 30:00")).toBeInTheDocument();
  });

  it("replaces an earlier Side B with the new result", async () => {
    recommendMock.mockResolvedValue({ side_b_tracks: [entry("7")], reason: null, profile_match: { matched: 1, ignored: 0 } });
    const user = userEvent.setup();
    render(<Harness initial={{ ...withSideA(track("1")), sideB: [entry("2")] }} />);

    await user.click(generate());

    const list = within(await screen.findByRole("list", { name: "Side B tracklist" }));
    expect(list.getByText("Song 7")).toBeInTheDocument();
    expect(list.queryByText("Song 2")).not.toBeInTheDocument();
  });
});

describe("SideBPanel: empty results and failures", () => {
  it.each(Object.entries(SIDE_B_REASON_MESSAGES) as [SideBReason, string][])(
    "explains the %s reason",
    async (reason, message) => {
      recommendMock.mockResolvedValue({ side_b_tracks: [], reason, profile_match: { matched: 1, ignored: 0 } });
      const user = userEvent.setup();
      render(<Harness initial={withSideA(track("1"))} />);

      await user.click(generate());

      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(screen.queryByRole("list", { name: "Side B tracklist" })).not.toBeInTheDocument();
    },
  );

  it("uses the exact friendly wording for each reason", () => {
    expect(SIDE_B_REASON_MESSAGES).toEqual({
      insufficient_audio_features:
        "None of your Side A tracks are in our mood catalog yet — pick tracks marked “Mood data” and try again.",
      dataset_unavailable: "Recommendations are offline right now.",
      no_candidates:
        "Nothing in the catalog matches that intent for this Side A — try another intent.",
      no_playable_matches:
        "We found matches but none can be played right now — try again later.",
    });
  });

  it("shows a generic message for an empty result without a reason", async () => {
    recommendMock.mockResolvedValue({ side_b_tracks: [], reason: null, profile_match: { matched: 1, ignored: 0 } });
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"))} />);
    await user.click(generate());
    expect(await screen.findByText(/couldn't build a side b this time/i)).toBeInTheDocument();
  });

  it("shows one neutral message when the request fails, and allows a retry", async () => {
    recommendMock.mockRejectedValueOnce(new sideBApi.SideBUnavailableError());
    recommendMock.mockResolvedValueOnce({ side_b_tracks: [entry("2")], reason: null, profile_match: { matched: 1, ignored: 0 } });
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"))} />);

    await user.click(generate());
    expect(await screen.findByText(/side b is unavailable right now/i)).toBeInTheDocument();
    expect(generate()).toBeEnabled();

    await user.click(generate());
    expect(await screen.findByRole("list", { name: "Side B tracklist" })).toBeInTheDocument();
    expect(screen.queryByText(/side b is unavailable right now/i)).not.toBeInTheDocument();
  });

  it("keeps the Side B the user already has when a new request comes back empty", async () => {
    recommendMock.mockResolvedValue({ side_b_tracks: [], reason: "no_candidates", profile_match: { matched: 1, ignored: 0 } });
    const user = userEvent.setup();
    render(<Harness initial={{ ...withSideA(track("1")), sideB: [entry("2")] }} />);

    await user.click(generate());

    expect(await screen.findByText(SIDE_B_REASON_MESSAGES.no_candidates)).toBeInTheDocument();
    expect(screen.getByText("Song 2")).toBeInTheDocument();
  });

  it("drops the answer when Side A changes while the request is in flight", async () => {
    let finish!: (value: sideBApi.RecommendSideBResponse) => void;
    let signal: AbortSignal | undefined;
    recommendMock.mockImplementation((_request, options) => {
      signal = options?.signal;
      return new Promise((resolve) => (finish = resolve));
    });
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"))} />);

    await user.click(generate());
    await user.click(screen.getByRole("button", { name: "add track" }));

    expect(signal?.aborted).toBe(true);
    expect(generate()).toBeEnabled();
    finish({ side_b_tracks: [entry("2")], reason: null, profile_match: { matched: 1, ignored: 0 } });
    await Promise.resolve();
    expect(screen.queryByRole("list", { name: "Side B tracklist" })).not.toBeInTheDocument();
  });
});

describe("SideBPanel: profile match line", () => {
  const profileLine = (text: string) => screen.queryByText(text);

  it("shows how many Side A tracks fed the profile when some were ignored", async () => {
    recommendMock.mockResolvedValue({
      side_b_tracks: [entry("2")],
      reason: null,
      profile_match: { matched: 2, ignored: 1 },
    });
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"), track("2"), track("3"))} />);

    await user.click(generate());

    expect(await screen.findByText("Mood profile based on 2 of 3 Side A tracks.")).toBeInTheDocument();
  });

  it("is hidden when every Side A track counted", async () => {
    recommendMock.mockResolvedValue({
      side_b_tracks: [entry("2")],
      reason: null,
      profile_match: { matched: 3, ignored: 0 },
    });
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"), track("2"), track("3"))} />);

    await user.click(generate());

    await screen.findByRole("list", { name: "Side B tracklist" });
    expect(screen.queryByText(/mood profile based on/i)).not.toBeInTheDocument();
  });

  it("is not shown for an empty result, where the reason message covers it", async () => {
    recommendMock.mockResolvedValue({
      side_b_tracks: [],
      reason: "insufficient_audio_features",
      profile_match: { matched: 0, ignored: 3 },
    });
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"), track("2"), track("3"))} />);

    await user.click(generate());

    expect(await screen.findByText(SIDE_B_REASON_MESSAGES.insufficient_audio_features)).toBeInTheDocument();
    expect(screen.queryByText(/mood profile based on/i)).not.toBeInTheDocument();
  });

  it("goes away with Clear Side B", async () => {
    recommendMock.mockResolvedValue({
      side_b_tracks: [entry("2")],
      reason: null,
      profile_match: { matched: 1, ignored: 1 },
    });
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"), track("2"))} />);
    await user.click(generate());
    expect(await screen.findByText("Mood profile based on 1 of 2 Side A tracks.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear Side B" }));
    expect(profileLine("Mood profile based on 1 of 2 Side A tracks.")).not.toBeInTheDocument();

    // A new response with every track counted leaves no note.
    recommendMock.mockResolvedValue({
      side_b_tracks: [entry("5")],
      reason: null,
      profile_match: { matched: 2, ignored: 0 },
    });
    await user.click(generate());
    await screen.findByRole("list", { name: "Side B tracklist" });
    expect(screen.queryByText(/mood profile based on/i)).not.toBeInTheDocument();
  });

  it("is replaced by the note of the newest response", async () => {
    recommendMock.mockResolvedValueOnce({
      side_b_tracks: [entry("2")],
      reason: null,
      profile_match: { matched: 1, ignored: 2 },
    });
    recommendMock.mockResolvedValueOnce({
      side_b_tracks: [entry("3")],
      reason: null,
      profile_match: { matched: 2, ignored: 1 },
    });
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"), track("2"), track("3"))} />);

    await user.click(generate());
    expect(await screen.findByText("Mood profile based on 1 of 3 Side A tracks.")).toBeInTheDocument();
    await user.click(generate());
    expect(await screen.findByText("Mood profile based on 2 of 3 Side A tracks.")).toBeInTheDocument();
    expect(screen.queryByText("Mood profile based on 1 of 3 Side A tracks.")).not.toBeInTheDocument();
  });

  it("is not shown for a Side B that was loaded and not generated here", () => {
    render(<Harness initial={{ ...withSideA(track("1")), sideB: [entry("2")] }} />);
    expect(screen.queryByText(/mood profile based on/i)).not.toBeInTheDocument();
  });
});

describe("SideBPanel: mood data badge on Side B entries", () => {
  it("marks only the entries that have audio_features", () => {
    render(
      <Harness
        initial={{
          ...withSideA(track("1")),
          sideB: [
            entry("2", "note", { audio_features: { energy: 0.5, valence: 0.4, tempo: 120 } }),
            entry("3"),
          ],
        }}
      />,
    );
    const [first, second] = within(screen.getByRole("list", { name: "Side B tracklist" })).getAllByRole(
      "listitem",
    );
    expect(within(first).getByText("Has mood data")).toBeInTheDocument();
    expect(within(second).queryByText("Has mood data")).not.toBeInTheDocument();
  });
});

describe("SideBPanel: clearing", () => {
  it("offers Clear Side B only when there is a Side B, and removes it", async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ ...withSideA(track("1")), sideB: [entry("2"), entry("3")] }} />);

    expect(screen.getByRole("list", { name: "Side B tracklist" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear Side B" }));

    expect(screen.queryByRole("list", { name: "Side B tracklist" })).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar", { name: "Side B capacity" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clear Side B" })).not.toBeInTheDocument();
    expect(generate()).toBeEnabled();
  });

  it("shows no Side B list or Clear button for a tape without Side B", () => {
    render(<Harness initial={withSideA(track("1"))} />);
    expect(screen.queryByRole("button", { name: "Clear Side B" })).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Side B tracklist" })).not.toBeInTheDocument();
  });

  it("cancels a request that is in flight", async () => {
    let signal: AbortSignal | undefined;
    recommendMock.mockImplementation((_request, options) => {
      signal = options?.signal;
      return new Promise(() => {});
    });
    const user = userEvent.setup();
    render(<Harness initial={{ ...withSideA(track("1")), sideB: [entry("2")] }} />);

    await user.click(generate());
    await user.click(screen.getByRole("button", { name: "Clear Side B" }));

    expect(signal?.aborted).toBe(true);
    expect(screen.queryByText("Generating Side B…")).not.toBeInTheDocument();
  });
});

describe("SideBPanel: unavailable tracks", () => {
  it("flags a Side B track that has no playable URL", () => {
    render(
      <Harness
        initial={{
          ...withSideA(track("1")),
          sideB: [entry("2", "note", { playback: { type: "external_only", url: null } })],
        }}
      />,
    );
    expect(screen.getByText("Unavailable")).toBeInTheDocument();
  });
});
