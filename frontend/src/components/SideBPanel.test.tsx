import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useReducer } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as sideBApi from "../api/sideB";
import { placeholderTrack } from "../domain/trackMeta";
import { SIDE_B_GENERAL_MIX_MESSAGE, SIDE_B_REASON_MESSAGES } from "../lib/sideBMessages";
import { initialTapeState, tapeReducer, type TapeState } from "../state/tapeReducer";
import { makeProfileMatch, makeSideBResponse, makeTrack } from "../test/fixtures";
import type { FallbackReason, SideBEntry, SideBReason } from "../types/sideB";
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
  origin: "catalog",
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
        languages={state.sideBLanguages}
        onLanguagesChange={(languages) => dispatch({ type: "setSideBLanguages", languages })}
        onGenerated={(entries) => dispatch({ type: "setSideB", entries })}
        onReplaced={(index, trackId, replacement) =>
          dispatch({ type: "replaceSideBEntry", index, trackId, entry: replacement })
        }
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

    finish(makeSideBResponse({ side_b_tracks: [entry("2")] }));
    expect(await screen.findByRole("list", { name: "Side B tracklist" })).toBeInTheDocument();
    expect(generate()).toBeEnabled();
    expect(screen.queryByText("Generating Side B…")).not.toBeInTheDocument();
  });

  it("sends Side A, the selected intent and the capacity of the format", async () => {
    recommendMock.mockResolvedValue(makeSideBResponse({ side_b_tracks: [entry("2")], reason: null, profile_match: makeProfileMatch() }));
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
    recommendMock.mockResolvedValue(makeSideBResponse({ side_b_tracks: [entry("2")], reason: null, profile_match: makeProfileMatch() }));
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"), placeholderTrack("dz_7"))} />);

    await user.click(generate());

    expect(recommendMock.mock.calls[0][0].side_a_tracks.map((t) => t.track_id)).toEqual(["dz_1"]);
  });

  it("shows each entry with title, artist, badge, duration, note and a capacity bar", async () => {
    recommendMock.mockResolvedValue(makeSideBResponse({
      side_b_tracks: [
        entry("2", "Similar mood to your Side A. Smooth transition from 120 to 124 BPM.", {
          source: "iTunes",
          source_badge: "via iTunes",
          duration_sec: 245,
        }),
        entry("3", "Flips the mood from valence 0.8 to 0.2.", { duration_sec: 300 }),
      ],
      reason: null,
      profile_match: makeProfileMatch(),
    }));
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
    recommendMock.mockResolvedValue(makeSideBResponse({ side_b_tracks: [entry("7")], reason: null, profile_match: makeProfileMatch() }));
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
      recommendMock.mockResolvedValue(makeSideBResponse({ side_b_tracks: [], reason, profile_match: makeProfileMatch() }));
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
        "We couldn't use these Side A tracks to build a mood profile — try adding a different track.",
      dataset_unavailable: "Recommendations are offline right now.",
      no_candidates:
        "Nothing in the catalog matches that intent for this Side A — try another intent.",
      no_playable_matches:
        "We found matches but none can be played right now — try again later.",
    });
  });

  it("shows a generic message for an empty result without a reason", async () => {
    recommendMock.mockResolvedValue(makeSideBResponse({ side_b_tracks: [], reason: null, profile_match: makeProfileMatch() }));
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"))} />);
    await user.click(generate());
    expect(await screen.findByText(/couldn't build a side b this time/i)).toBeInTheDocument();
  });

  it("shows one neutral message when the request fails, and allows a retry", async () => {
    recommendMock.mockRejectedValueOnce(new sideBApi.SideBUnavailableError());
    recommendMock.mockResolvedValueOnce(makeSideBResponse({ side_b_tracks: [entry("2")], reason: null, profile_match: makeProfileMatch() }));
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
    recommendMock.mockResolvedValue(makeSideBResponse({ side_b_tracks: [], reason: "no_candidates", profile_match: makeProfileMatch() }));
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
    finish(makeSideBResponse({ side_b_tracks: [entry("2")] }));
    await Promise.resolve();
    expect(screen.queryByRole("list", { name: "Side B tracklist" })).not.toBeInTheDocument();
  });
});

describe("SideBPanel: profile match line", () => {
  const MIXED = "Mood profile: 2 tracks from our catalog, 3 estimated from artist/genre info.";
  const profileLine = () => screen.queryByText(/^mood profile:/i);
  const anyLine = () =>
    screen.queryByText(/^mood profile:|didn't have mood info/i);

  const respond = (profile_match: sideBApi.RecommendSideBResponse["profile_match"]) =>
    recommendMock.mockResolvedValue(makeSideBResponse({ side_b_tracks: [entry("2")], reason: null, profile_match }));

  async function generateWith(sideA: Track[]) {
    const user = userEvent.setup();
    render(<Harness initial={withSideA(...sideA)} />);
    await user.click(generate());
    await screen.findByRole("list", { name: "Side B tracklist" });
    return user;
  }

  it("shows no line when every Side A track came from the catalog", async () => {
    respond(makeProfileMatch({ exact: 3 }));
    await generateWith([track("1"), track("2"), track("3")]);
    expect(anyLine()).not.toBeInTheDocument();
  });

  it("says how many tracks came from the catalog and how many were estimated", async () => {
    respond(
      makeProfileMatch({ exact: 2, estimated: 3, estimated_by: { artist: 1, genre: 2, default: 0 } }),
    );
    await generateWith([track("1"), track("2"), track("3"), track("4"), track("5")]);
    expect(screen.getByText(MIXED)).toBeInTheDocument();
  });

  it("uses the singular for one catalog track", async () => {
    respond(
      makeProfileMatch({ exact: 1, estimated: 1, estimated_by: { artist: 0, genre: 1, default: 0 } }),
    );
    await generateWith([track("1"), track("2")]);
    expect(
      screen.getByText("Mood profile: 1 track from our catalog, 1 estimated from artist/genre info."),
    ).toBeInTheDocument();
  });

  it("describes a profile that is estimated only", async () => {
    respond(
      makeProfileMatch({ exact: 0, estimated: 3, estimated_by: { artist: 1, genre: 2, default: 0 } }),
    );
    await generateWith([track("1"), track("2"), track("3")]);
    expect(
      screen.getByText("Mood profile: 3 tracks estimated from artist/genre info."),
    ).toBeInTheDocument();
  });

  it("does not count tracks that fell back to the average as estimated", async () => {
    respond(
      makeProfileMatch({ exact: 1, estimated: 3, estimated_by: { artist: 0, genre: 1, default: 2 } }),
    );
    await generateWith([track("1"), track("2"), track("3"), track("4")]);
    expect(
      screen.getByText(
        "Mood profile: 1 track from our catalog, 1 estimated from artist/genre info, 2 without mood info (not used).",
      ),
    ).toBeInTheDocument();
  });

  it("explains a general mix when every track fell back to the average", async () => {
    respond(
      makeProfileMatch({ exact: 0, estimated: 2, estimated_by: { artist: 0, genre: 0, default: 2 } }),
    );
    await generateWith([track("1"), track("2")]);
    expect(
      screen.getByText(
        "We didn't have mood info for these tracks, so this Side B is a general mix — add a track marked “Mood data” to steer it.",
      ),
    ).toBeInTheDocument();
    expect(SIDE_B_GENERAL_MIX_MESSAGE).toMatch(/^We didn't have mood info/);
  });

  it("never reads like an error", async () => {
    respond(
      makeProfileMatch({ exact: 0, estimated: 2, estimated_by: { artist: 0, genre: 0, default: 2 } }),
    );
    await generateWith([track("1"), track("2")]);
    const line = screen.getByText(SIDE_B_GENERAL_MIX_MESSAGE);
    expect(line).not.toHaveAttribute("role", "alert");
    expect(line.textContent).not.toMatch(/error|fail|couldn't|unable|sorry/i);
  });

  it("reads the previous {matched, ignored} shape through the API client", async () => {
    // The real client turns the old shape into `exact`: all exact, so no line.
    const real = await vi.importActual<typeof import("../api/sideB")>("../api/sideB");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              side_b_tracks: [entry("2")],
              reason: null,
              profile_match: { matched: 2, ignored: 1 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );
    recommendMock.mockImplementation(real.recommendSideB);
    try {
      await generateWith([track("1"), track("2"), track("3")]);
      expect(anyLine()).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("is not shown for an empty result, where the reason message covers it", async () => {
    recommendMock.mockResolvedValue(makeSideBResponse({
      side_b_tracks: [],
      reason: "insufficient_audio_features",
      profile_match: makeProfileMatch({ exact: 0, ignored: 3 }),
    }));
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"), track("2"), track("3"))} />);

    await user.click(generate());

    expect(await screen.findByText(SIDE_B_REASON_MESSAGES.insufficient_audio_features)).toBeInTheDocument();
    expect(anyLine()).not.toBeInTheDocument();
  });

  it("goes away with Clear Side B", async () => {
    respond(
      makeProfileMatch({ exact: 2, estimated: 3, estimated_by: { artist: 1, genre: 2, default: 0 } }),
    );
    const user = await generateWith([track("1"), track("2")]);
    expect(screen.getByText(MIXED)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear Side B" }));
    expect(screen.queryByText(MIXED)).not.toBeInTheDocument();

    // A new response with every track from the catalog leaves no line.
    respond(makeProfileMatch({ exact: 2 }));
    await user.click(generate());
    await screen.findByRole("list", { name: "Side B tracklist" });
    expect(anyLine()).not.toBeInTheDocument();
  });

  it("is replaced by the line of the newest response", async () => {
    recommendMock.mockResolvedValueOnce(makeSideBResponse({
      side_b_tracks: [entry("2")],
      reason: null,
      profile_match: makeProfileMatch({
        exact: 1,
        estimated: 2,
        estimated_by: { artist: 2, genre: 0, default: 0 },
      }),
    }));
    recommendMock.mockResolvedValueOnce(makeSideBResponse({
      side_b_tracks: [entry("3")],
      reason: null,
      profile_match: makeProfileMatch({
        exact: 2,
        estimated: 1,
        estimated_by: { artist: 0, genre: 1, default: 0 },
      }),
    }));
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"), track("2"), track("3"))} />);

    await user.click(generate());
    expect(
      await screen.findByText("Mood profile: 1 track from our catalog, 2 estimated from artist/genre info."),
    ).toBeInTheDocument();
    await user.click(generate());
    expect(
      await screen.findByText("Mood profile: 2 tracks from our catalog, 1 estimated from artist/genre info."),
    ).toBeInTheDocument();
    expect(profileLine()).toBeInTheDocument();
    expect(
      screen.queryByText("Mood profile: 1 track from our catalog, 2 estimated from artist/genre info."),
    ).not.toBeInTheDocument();
  });

  it("is not shown for a Side B that was loaded and not generated here", () => {
    render(<Harness initial={{ ...withSideA(track("1")), sideB: [entry("2")] }} />);
    expect(anyLine()).not.toBeInTheDocument();
  });
});

describe("SideBPanel: tracks without mood data", () => {
  it("still generates and shows results when no Side A track has mood data", async () => {
    recommendMock.mockResolvedValue(makeSideBResponse({
      side_b_tracks: [entry("2", "Same Vibe: close to your Side A.")],
      reason: null,
      profile_match: makeProfileMatch({
        exact: 0,
        estimated: 2,
        estimated_by: { artist: 0, genre: 0, default: 2 },
      }),
    }));
    const user = userEvent.setup();
    // `track()` has `audio_features: null`: nothing here is marked "Mood data".
    render(<Harness initial={withSideA(track("1"), track("2"))} />);

    expect(generate()).toBeEnabled();
    await user.click(generate());

    expect(recommendMock).toHaveBeenCalledTimes(1);
    expect(recommendMock.mock.calls[0][0].side_a_tracks).toHaveLength(2);
    expect(await screen.findByRole("list", { name: "Side B tracklist" })).toBeInTheDocument();
    expect(screen.getByText("Same Vibe: close to your Side A.")).toBeInTheDocument();
    expect(screen.getByText(SIDE_B_GENERAL_MIX_MESSAGE)).toBeInTheDocument();
  });

  it("shows the rewritten message when the backend still cannot use the tracks", async () => {
    recommendMock.mockResolvedValue(makeSideBResponse({
      side_b_tracks: [],
      reason: "insufficient_audio_features",
      profile_match: makeProfileMatch({ exact: 0, ignored: 1 }),
    }));
    const user = userEvent.setup();
    render(<Harness initial={withSideA(track("1"))} />);
    await user.click(generate());
    expect(
      await screen.findByText(
        "We couldn't use these Side A tracks to build a mood profile — try adding a different track.",
      ),
    ).toBeInTheDocument();
    expect(generate()).toBeEnabled();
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

describe("SideBPanel: catalog pick pill on Side B entries", () => {
  const listItems = () =>
    within(screen.getByRole("list", { name: "Side B tracklist" })).getAllByRole("listitem");
  const live = (id: string, overrides: Partial<Track> = {}): SideBEntry => ({
    ...entry(id, "n", overrides),
    origin: "live",
  });

  it("marks catalog entries with visible text and an accessible name, and not live entries", () => {
    render(
      <Harness
        initial={{ ...withSideA(track("1")), sideB: [live("2"), entry("3", "Mood match.")] }}
      />,
    );
    const [liveItem, catalogItem] = listItems();
    expect(within(catalogItem).getByText("Catalog pick")).toBeVisible();
    expect(within(catalogItem).getByText(/^Catalog pick, from our mood catalog$/)).toBeInTheDocument();
    expect(within(liveItem).queryByText("Catalog pick")).not.toBeInTheDocument();
    expect(within(liveItem).queryByText(/from our mood catalog/)).not.toBeInTheDocument();
  });

  it("no longer has a Fresh pick pill", () => {
    render(<Harness initial={{ ...withSideA(track("1")), sideB: [live("2"), entry("3")] }} />);
    expect(screen.queryByText(/fresh pick/i)).not.toBeInTheDocument();
  });

  it("does not rely on colour alone: the pill has a dashed border and text", () => {
    render(<Harness initial={{ ...withSideA(track("1")), sideB: [entry("2")] }} />);
    const pill = screen.getByText("Catalog pick").parentElement as HTMLElement;
    expect(pill).toHaveClass("border-dashed");
    expect(pill).toHaveTextContent("Catalog pick");
  });

  it("is independent of the Mood data badge", () => {
    const features = { energy: 0.5, valence: 0.4, tempo: 120 };
    render(
      <Harness
        initial={{
          ...withSideA(track("1")),
          sideB: [
            entry("2", "n", { audio_features: features }),
            entry("3"),
            live("4", { audio_features: features }),
          ],
        }}
      />,
    );
    const [withBoth, catalogOnly, moodOnly] = listItems();
    expect(within(withBoth).getByText("Catalog pick")).toBeInTheDocument();
    expect(within(withBoth).getByText("Has mood data")).toBeInTheDocument();
    expect(within(catalogOnly).getByText("Catalog pick")).toBeInTheDocument();
    expect(within(catalogOnly).queryByText("Has mood data")).not.toBeInTheDocument();
    expect(within(moodOnly).queryByText("Catalog pick")).not.toBeInTheDocument();
    expect(within(moodOnly).getByText("Has mood data")).toBeInTheDocument();
  });

  it("shows the pill for a generated result", async () => {
    const user = userEvent.setup();
    recommendMock.mockResolvedValue(
      makeSideBResponse({ side_b_tracks: [live("2"), entry("3")], fallback_reason: "too_few_live" }),
    );
    render(<Harness initial={withSideA(track("1"))} />);
    await user.click(generate());
    await screen.findByRole("list", { name: "Side B tracklist" });
    const [liveItem, catalogItem] = listItems();
    expect(within(liveItem).queryByText("Catalog pick")).not.toBeInTheDocument();
    expect(within(catalogItem).getByText("Catalog pick")).toBeInTheDocument();
  });
});

describe("SideBPanel: why the catalog filled in", () => {
  const live = (id: string): SideBEntry => ({ ...entry(id), origin: "live" });
  const TOO_FEW = "Live search found only a few tracks, so we topped up from our mood catalog.";
  const SLOW = "Live search was slow or busy, so these come from our mood catalog.";

  async function generated(
    fallback_reason: FallbackReason,
    entries: SideBEntry[] = [live("2"), entry("3")],
  ) {
    const user = userEvent.setup();
    recommendMock.mockResolvedValue(makeSideBResponse({ side_b_tracks: entries, fallback_reason }));
    render(<Harness initial={withSideA(track("1"))} />);
    await user.click(generate());
    await screen.findByRole("list", { name: "Side B tracklist" });
  }

  it.each([
    ["too_few_live", TOO_FEW],
    ["live_timeout", SLOW],
    ["live_rate_limited", SLOW],
    ["live_error", SLOW],
  ] as const)("shows one neutral line for %s", async (reason, text) => {
    await generated(reason);
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getAllByText(/mood catalog/i).filter((el) => el.tagName === "P")).toHaveLength(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows no line for live_disabled", async () => {
    await generated("live_disabled");
    expect(screen.queryByText(TOO_FEW)).not.toBeInTheDocument();
    expect(screen.queryByText(SLOW)).not.toBeInTheDocument();
  });

  it("shows no line for none", async () => {
    await generated("none");
    expect(screen.queryByText(TOO_FEW)).not.toBeInTheDocument();
    expect(screen.queryByText(SLOW)).not.toBeInTheDocument();
  });

  it("shows no line when every pick is live, whatever the reason", async () => {
    await generated("too_few_live", [live("2"), live("3")]);
    expect(screen.queryByText(TOO_FEW)).not.toBeInTheDocument();
  });

  it("sits next to the profile line", async () => {
    const user = userEvent.setup();
    recommendMock.mockResolvedValue(
      makeSideBResponse({
        side_b_tracks: [live("2"), entry("3")],
        profile_match: makeProfileMatch({
          exact: 1,
          estimated: 1,
          estimated_by: { artist: 1, genre: 0, default: 0 },
        }),
        fallback_reason: "too_few_live",
      }),
    );
    render(<Harness initial={withSideA(track("1"))} />);
    await user.click(generate());
    await screen.findByRole("list", { name: "Side B tracklist" });
    expect(screen.getByText(/^Mood profile:/)).toBeInTheDocument();
    expect(screen.getByText(TOO_FEW)).toBeInTheDocument();
  });

  it("is not shown for a Side B that was not generated here", () => {
    render(<Harness initial={{ ...withSideA(track("1")), sideB: [entry("2")] }} />);
    expect(screen.queryByText(TOO_FEW)).not.toBeInTheDocument();
    expect(screen.queryByText(SLOW)).not.toBeInTheDocument();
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
