import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useMemo, useReducer } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as sideBApi from "../api/sideB";
import { DEFAULT_TAPE_DESIGN } from "../domain/design";
import { UNAVAILABLE_PLAYBACK } from "../domain/trackMeta";
import {
  SIDE_B_NO_REPLACEMENT_MESSAGE,
  SIDE_B_REASON_MESSAGES,
  SIDE_B_REPLACE_FAILED_MESSAGE,
  SIDE_B_UNAVAILABLE_MESSAGE,
} from "../lib/sideBMessages";
import { usePlayer } from "../player/usePlayer";
import { initialTapeState, tapeReducer, type TapeState } from "../state/tapeReducer";
import { HARNESS_START_TIME, flush, makeHarness, type PlayerHarness } from "../test/fakeAudio";
import { makeProfileMatch, makeSideBResponse, makeTrack } from "../test/fixtures";
import type { ReplaceSideBResponse, SideBEntry } from "../types/sideB";
import type { Track } from "../types/track";
import { Player } from "./Player";
import { SideBPanel } from "./SideBPanel";

vi.mock("../api/sideB", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/sideB")>()),
  recommendSideB: vi.fn(),
  replaceSideBTrack: vi.fn(),
}));

const recommendMock = vi.mocked(sideBApi.recommendSideB);
const replaceMock = vi.mocked(sideBApi.replaceSideBTrack);

const track = (id: string, overrides: Partial<Track> = {}) =>
  makeTrack({
    track_id: `dz_${id}`,
    title: `Song ${id}`,
    artist: `Artist ${id}`,
    duration_sec: 200,
    playback: { type: "stream", url: `https://old.test/${id}.mp3` },
    ...overrides,
  });

const entry = (
  id: string,
  note = `Because of ${id}.`,
  origin: SideBEntry["origin"] = "catalog",
  overrides: Partial<Track> = {},
): SideBEntry => ({ track: track(id, overrides), explainability_note: note, origin });

let h: PlayerHarness;

/** The Side B panel with a real engine on fake audio, and the player to drive it. */
function Harness({ initial = {} }: { initial?: Partial<TapeState> }) {
  const [state, dispatch] = useReducer(tapeReducer, { ...initialTapeState, ...initial });
  const sideBTracks = useMemo(() => state.sideB.map((e) => e.track), [state.sideB]);
  const player = usePlayer(state.sideA, sideBTracks, h.deps);
  return (
    <>
      <button onClick={() => dispatch({ type: "addTrack", track: track("90") })}>add track</button>
      <Player player={player} design={DEFAULT_TAPE_DESIGN} />
      <SideBPanel
        format={state.format}
        sideA={state.sideA}
        sideB={state.sideB}
        languages={state.sideBLanguages}
        onLanguagesChange={(languages) => dispatch({ type: "setSideBLanguages", languages })}
        player={player}
        onGenerated={(entries) => dispatch({ type: "setSideB", entries })}
        onReplaced={(index, trackId, replacement) =>
          dispatch({ type: "replaceSideBEntry", index, trackId, entry: replacement })
        }
        onClear={() => dispatch({ type: "clearSideB" })}
      />
    </>
  );
}

const sideAOf = (...ids: string[]) => ids.map((id) => track(id));
const withSides = (a: string[], b: SideBEntry[]): Partial<TapeState> => ({ sideA: sideAOf(...a), sideB: b });

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const regenerate = () => button("Regenerate Side B");
const generate = () => button("Generate Side B");
const replaceButton = (title: string) => button(`Replace ${title}`);
const rows = () => within(screen.getByRole("list", { name: "Side B tracklist" })).getAllByRole("listitem");
const titles = () => rows().map((row) => within(row).getAllByText(/^Song /)[0].textContent);
const notices = () => screen.getByRole("status", { name: "Player notices" });
const lastRequest = () => recommendMock.mock.calls.at(-1)?.[0];
const lastReplace = () => replaceMock.mock.calls.at(-1)?.[0];

/** A promise the test settles by hand, to hold a request in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const respondWith = (ids: string[]) =>
  recommendMock.mockResolvedValueOnce(
    makeSideBResponse({ side_b_tracks: ids.map((id) => entry(id)) }),
  );

const replacement = (id: string, overrides: Partial<ReplaceSideBResponse> = {}): ReplaceSideBResponse => ({
  entry: entry(id, `New note for ${id}.`, "live"),
  reason: null,
  profile_match: makeProfileMatch(),
  fallback_reason: "none",
  ...overrides,
});

beforeEach(() => {
  recommendMock.mockReset();
  replaceMock.mockReset();
  h = makeHarness([
    ...sideAOf("1", "2", "90"),
    ...["3", "4", "5", "6", "7", "8", "20", "21", "22"].map((id) => track(id)),
  ]);
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);
});

async function playSideB() {
  const user = userEvent.setup();
  await user.click(button("Flip to Side B"));
  await user.click(button("Play"));
  await act(flush);
  act(() => h.cors.canPlay());
  return user;
}

describe("SideBPanel: regenerate", () => {
  it("is offered only when there is a Side B", () => {
    const { unmount } = render(<Harness initial={withSides(["1"], [])} />);
    expect(screen.queryByRole("button", { name: "Regenerate Side B" })).not.toBeInTheDocument();
    unmount();
    render(<Harness initial={withSides(["1"], [entry("3")])} />);
    expect(regenerate()).toBeEnabled();
  });

  it("asks for the same intent, excluding the Side B that is on screen", async () => {
    const user = userEvent.setup();
    respondWith(["4", "5"]);
    render(<Harness initial={withSides(["1", "2"], [entry("3"), entry("6")])} />);
    await user.click(screen.getByRole("radio", { name: "Plot Twist" }));

    await user.click(regenerate());

    expect(recommendMock).toHaveBeenCalledTimes(1);
    expect(lastRequest()).toMatchObject({
      intent: "PLOT_TWIST",
      max_side_sec: 1800,
      exclude_track_ids: ["dz_3", "dz_6"],
    });
    expect(lastRequest()?.side_a_tracks.map((t) => t.track_id)).toEqual(["dz_1", "dz_2"]);
    expect(await screen.findByText("Song 4")).toBeInTheDocument();
    expect(titles()).toEqual(["Song 4", "Song 5"]);
  });

  it("adds the Side B it replaced to a history that later requests exclude, newest first", async () => {
    const user = userEvent.setup();
    respondWith(["4", "5"]);
    respondWith(["7"]);
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);

    await user.click(regenerate());
    await screen.findByText("Song 4");
    await user.click(regenerate());
    await screen.findByText("Song 7");

    expect(lastRequest()?.exclude_track_ids).toEqual(["dz_4", "dz_5", "dz_3", "dz_6"]);
  });

  it("caps the exclusions at 300, keeping the current Side B", async () => {
    const user = userEvent.setup();
    const batch = (round: number) =>
      Array.from({ length: 60 }, (_, i) => entry(`${round}${String(i).padStart(2, "0")}`));
    for (let round = 1; round <= 7; round += 1) {
      recommendMock.mockResolvedValueOnce(makeSideBResponse({ side_b_tracks: batch(round) }));
    }
    render(<Harness initial={withSides(["1"], batch(0))} />);

    for (let round = 1; round <= 6; round += 1) {
      await user.click(regenerate());
      await screen.findByText(`Song ${round}00`);
    }
    await user.click(regenerate());
    await screen.findByText("Song 700");

    const sent = lastRequest()?.exclude_track_ids ?? [];
    expect(sent).toHaveLength(300);
    // The 60 tracks on screen before the last request come first.
    expect(sent.slice(0, 60)).toEqual(batch(6).map((e) => e.track.track_id));
    expect(new Set(sent).size).toBe(300);
    // Seven rounds of 60 rows are heavy for jsdom: under a loaded full run this needs more than 5 s.
  }, 20_000);

  it("starts the history again when Side A changes", async () => {
    const user = userEvent.setup();
    respondWith(["4"]);
    respondWith(["5"]);
    render(<Harness initial={withSides(["1"], [entry("3")])} />);
    await user.click(regenerate());
    await screen.findByText("Song 4");

    await user.click(button("add track"));
    await user.click(regenerate());
    await screen.findByText("Song 5");

    expect(lastRequest()?.exclude_track_ids).toEqual(["dz_4"]);
  });

  it("starts the history again when the intent changes", async () => {
    const user = userEvent.setup();
    respondWith(["4"]);
    respondWith(["5"]);
    render(<Harness initial={withSides(["1"], [entry("3")])} />);
    await user.click(regenerate());
    await screen.findByText("Song 4");

    await user.click(screen.getByRole("radio", { name: "Deep Cut Discovery" }));
    await user.click(regenerate());
    await screen.findByText("Song 5");

    expect(lastRequest()).toMatchObject({ intent: "DEEP_CUT_DISCOVERY", exclude_track_ids: ["dz_4"] });
  });

  it("keeps the history when the same Side A and intent are used again", async () => {
    const user = userEvent.setup();
    respondWith(["4"]);
    respondWith(["5"]);
    render(<Harness initial={withSides(["1"], [entry("3")])} />);
    await user.click(regenerate());
    await screen.findByText("Song 4");
    await user.click(screen.getByRole("radio", { name: "Plot Twist" }));
    await user.click(screen.getByRole("radio", { name: "Same Vibe" }));
    await user.click(regenerate());
    await screen.findByText("Song 5");
    // Changing the intent and changing it back is still a change: the history restarted.
    expect(lastRequest()?.exclude_track_ids).toEqual(["dz_4"]);
  });

  it("disables the buttons while the request is in flight and enables them after", async () => {
    const user = userEvent.setup();
    const pending = deferred<Awaited<ReturnType<typeof sideBApi.recommendSideB>>>();
    recommendMock.mockReturnValueOnce(pending.promise);
    render(<Harness initial={withSides(["1"], [entry("3")])} />);

    await user.click(regenerate());

    expect(regenerate()).toBeDisabled();
    expect(regenerate()).toHaveAttribute("aria-busy", "true");
    expect(generate()).toBeDisabled();
    expect(replaceButton("Song 3")).toHaveAttribute("aria-disabled", "true");
    await user.click(regenerate());
    expect(recommendMock).toHaveBeenCalledTimes(1);

    await act(async () => pending.resolve(makeSideBResponse({ side_b_tracks: [entry("4")] })));
    expect(await screen.findByText("Song 4")).toBeInTheDocument();
    expect(regenerate()).toBeEnabled();
    expect(replaceButton("Song 4")).toHaveAttribute("aria-disabled", "false");
  });

  it("stops Side B, goes back to track 0 and says so when the deck is on Side B", async () => {
    respondWith(["4", "5"]);
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);
    const user = await playSideB();
    await user.click(button("Next track"));
    await act(flush);
    act(() => h.cors.canPlay());
    expect(screen.getByText("Track 2 of 2")).toBeInTheDocument();

    await user.click(regenerate());

    await waitFor(() => expect(titles()).toEqual(["Song 4", "Song 5"]));
    expect(notices()).toHaveTextContent("Side B was regenerated.");
    expect(screen.getByText("Track 1 of 2")).toBeInTheDocument();
    expect(h.cors.paused).toBe(true);
    // Not playing: the toggle is named "Play" (it would be "Pause" while running).
    expect(button("Play")).not.toHaveAttribute("data-state", "playing");
    expect(screen.getByText("Side B", { selector: "p" })).toBeInTheDocument();
  });

  it("leaves Side A playing when the deck is on Side A", async () => {
    respondWith(["4", "5"]);
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);
    const user = userEvent.setup();
    await user.click(button("Play"));
    await act(flush);
    act(() => h.cors.canPlay());

    await user.click(regenerate());
    await screen.findByText("Song 4");

    expect(h.cors.paused).toBe(false);
    // Still playing: the toggle is named "Pause".
    expect(button("Pause")).toHaveAttribute("data-state", "playing");
    expect(notices()).not.toHaveTextContent("Side B was regenerated.");
    // Side B starts from track 0 the next time it is flipped to.
    await user.click(button("Flip to Side B"));
    expect(screen.getByText("Track 1 of 2")).toBeInTheDocument();
  });

  it("keeps the previous Side B, and the deck, when the answer is empty", async () => {
    recommendMock.mockResolvedValueOnce(
      makeSideBResponse({ side_b_tracks: [], reason: "no_candidates" }),
    );
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);
    const user = await playSideB();

    await user.click(regenerate());

    expect(await screen.findByText(SIDE_B_REASON_MESSAGES.no_candidates)).toBeInTheDocument();
    expect(titles()).toEqual(["Song 3", "Song 6"]);
    expect(h.cors.paused).toBe(false);
    expect(notices()).not.toHaveTextContent("Side B was regenerated.");
    expect(regenerate()).toBeEnabled();
  });

  it("keeps the previous Side B and says so neutrally when the request fails", async () => {
    recommendMock.mockRejectedValueOnce(new sideBApi.SideBUnavailableError());
    const user = userEvent.setup();
    render(<Harness initial={withSides(["1"], [entry("3")])} />);

    await user.click(regenerate());

    expect(await screen.findByText(SIDE_B_UNAVAILABLE_MESSAGE)).toBeInTheDocument();
    expect(titles()).toEqual(["Song 3"]);
  });

  it("does not add to the history when the answer is empty", async () => {
    const user = userEvent.setup();
    recommendMock.mockResolvedValueOnce(makeSideBResponse({ side_b_tracks: [], reason: "no_candidates" }));
    respondWith(["4"]);
    render(<Harness initial={withSides(["1"], [entry("3")])} />);
    await user.click(regenerate());
    await screen.findByText(SIDE_B_REASON_MESSAGES.no_candidates);

    await user.click(regenerate());
    await screen.findByText("Song 4");

    expect(lastRequest()?.exclude_track_ids).toEqual(["dz_3"]);
  });
});

describe("SideBPanel: replace one track", () => {
  it("gives every row a button named Replace <title>", () => {
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);
    expect(replaceButton("Song 3")).toBeEnabled();
    expect(replaceButton("Song 6")).toHaveAttribute("aria-disabled", "false");
  });

  it("sends the Side A, the intent, the capacity, the Side B in order, the index and the history", async () => {
    const user = userEvent.setup();
    replaceMock.mockResolvedValue(replacement("20"));
    render(<Harness initial={withSides(["1", "2"], [entry("3"), entry("6"), entry("7")])} />);
    await user.click(screen.getByRole("radio", { name: "Deep Cut Discovery" }));

    await user.click(replaceButton("Song 6"));

    expect(replaceMock).toHaveBeenCalledTimes(1);
    const body = lastReplace();
    expect(body).toMatchObject({
      intent: "DEEP_CUT_DISCOVERY",
      max_side_sec: 1800,
      replace_index: 1,
      exclude_track_ids: [],
    });
    expect(body?.side_a_tracks.map((t) => t.track_id)).toEqual(["dz_1", "dz_2"]);
    expect(body?.side_b_tracks.map((t) => t.track_id)).toEqual(["dz_3", "dz_6", "dz_7"]);
  });

  it("swaps the entry in place with its new note and origin, and recomputes the capacity", async () => {
    const user = userEvent.setup();
    replaceMock.mockResolvedValue({
      ...replacement("20"),
      entry: { ...entry("20", "A better fit.", "live"), track: track("20", { duration_sec: 100 }) },
    });
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6"), entry("7")])} />);
    const capacity = () => screen.getByRole("progressbar", { name: "Side B capacity" });
    expect(capacity()).toHaveAttribute("aria-valuenow", "600");

    await user.click(replaceButton("Song 6"));

    expect(await screen.findByText("Song 20")).toBeInTheDocument();
    expect(titles()).toEqual(["Song 3", "Song 20", "Song 7"]);
    expect(within(rows()[1]).getByText("A better fit.")).toBeInTheDocument();
    expect(within(rows()[1]).queryByText("Catalog pick")).not.toBeInTheDocument();
    expect(within(rows()[0]).getByText("Catalog pick")).toBeInTheDocument();
    expect(capacity()).toHaveAttribute("aria-valuenow", "500");
    expect(screen.queryByText("Song 6")).not.toBeInTheDocument();
  });

  it("adds the old track to the history for the next replace and regenerate", async () => {
    const user = userEvent.setup();
    replaceMock.mockResolvedValueOnce(replacement("20")).mockResolvedValueOnce(replacement("21"));
    respondWith(["4"]);
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6"), entry("7")])} />);

    await user.click(replaceButton("Song 6"));
    await screen.findByText("Song 20");
    await user.click(replaceButton("Song 3"));
    await screen.findByText("Song 21");

    expect(lastReplace()?.exclude_track_ids).toEqual(["dz_6"]);
    await user.click(regenerate());
    await screen.findByText("Song 4");
    // Current Side B first, then the replaced tracks newest first.
    expect(lastRequest()?.exclude_track_ids).toEqual(["dz_21", "dz_20", "dz_7", "dz_3", "dz_6"]);
  });

  it("shows a row-level loading state while waiting, and leaves the other rows interactive", async () => {
    const user = userEvent.setup();
    const pending = deferred<ReplaceSideBResponse>();
    replaceMock.mockReturnValueOnce(pending.promise);
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);

    await user.click(replaceButton("Song 3"));

    const [first, second] = rows();
    expect(first).toHaveAttribute("aria-busy", "true");
    expect(within(first).getByText("Replacing…")).toBeInTheDocument();
    expect(replaceButton("Song 3")).toHaveAttribute("aria-disabled", "true");
    expect(second).not.toHaveAttribute("aria-busy");
    expect(within(second).queryByText("Replacing…")).not.toBeInTheDocument();
    // The player and the panel controls outside the row still work.
    expect(button("Play")).toBeEnabled();
    expect(screen.getByRole("radio", { name: "Plot Twist" })).toBeEnabled();

    await act(async () => pending.resolve(replacement("20")));
    expect(await screen.findByText("Song 20")).toBeInTheDocument();
    expect(screen.queryByText("Replacing…")).not.toBeInTheDocument();
  });

  it("runs only one replace at a time", async () => {
    const user = userEvent.setup();
    const pending = deferred<ReplaceSideBResponse>();
    replaceMock.mockReturnValueOnce(pending.promise);
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);

    await user.click(replaceButton("Song 3"));
    const other = replaceButton("Song 6");
    expect(other).toHaveAttribute("aria-disabled", "true");
    expect(other).toHaveAccessibleDescription("Another track is being replaced");
    await user.click(other);
    expect(replaceMock).toHaveBeenCalledTimes(1);
    expect(generate()).toBeDisabled();
    expect(regenerate()).toBeDisabled();

    await act(async () => pending.resolve(replacement("20")));
    await screen.findByText("Song 20");
    expect(replaceButton("Song 6")).toHaveAttribute("aria-disabled", "false");
    expect(regenerate()).toBeEnabled();
  });

  it("says nothing fits and keeps the track on no_replacement", async () => {
    const user = userEvent.setup();
    replaceMock.mockResolvedValue({
      entry: null,
      reason: "no_replacement",
      profile_match: makeProfileMatch(),
      fallback_reason: "none",
    });
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);

    await user.click(replaceButton("Song 6"));

    expect(await screen.findByText("No other track fits here right now.")).toBeInTheDocument();
    expect(SIDE_B_NO_REPLACEMENT_MESSAGE).toBe("No other track fits here right now.");
    expect(titles()).toEqual(["Song 3", "Song 6"]);
    expect(within(rows()[1]).getByText(SIDE_B_NO_REPLACEMENT_MESSAGE)).toBeInTheDocument();
    expect(within(rows()[0]).queryByText(SIDE_B_NO_REPLACEMENT_MESSAGE)).not.toBeInTheDocument();
    expect(replaceButton("Song 6")).toHaveAttribute("aria-disabled", "false");
    // A later try clears the message.
    replaceMock.mockResolvedValue(replacement("20"));
    await user.click(replaceButton("Song 6"));
    await screen.findByText("Song 20");
    expect(screen.queryByText(SIDE_B_NO_REPLACEMENT_MESSAGE)).not.toBeInTheDocument();
  });

  it("does not add a track to the history when nothing replaced it", async () => {
    const user = userEvent.setup();
    replaceMock.mockResolvedValueOnce({
      entry: null,
      reason: "no_replacement",
      profile_match: makeProfileMatch(),
      fallback_reason: "none",
    });
    replaceMock.mockResolvedValueOnce(replacement("20"));
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);

    await user.click(replaceButton("Song 6"));
    await screen.findByText(SIDE_B_NO_REPLACEMENT_MESSAGE);
    await user.click(replaceButton("Song 3"));
    await screen.findByText("Song 20");

    expect(lastReplace()?.exclude_track_ids).toEqual([]);
  });

  it("disables the replace button of the playing track, with the reason, and keeps it discoverable", async () => {
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);
    const user = await playSideB();

    const playing = replaceButton("Song 3");
    expect(playing).toHaveAttribute("aria-disabled", "true");
    expect(playing).not.toBeDisabled();
    expect(playing).toHaveAccessibleDescription("Playing — pause to replace");
    expect(within(rows()[0]).getByText("Playing — pause to replace")).toBeVisible();
    await user.click(playing);
    expect(replaceMock).not.toHaveBeenCalled();
    expect(replaceButton("Song 6")).toHaveAttribute("aria-disabled", "false");

    // Pausing lifts the block.
    await user.click(button("Pause"));
    expect(replaceButton("Song 3")).toHaveAttribute("aria-disabled", "false");
    expect(screen.queryByText("Playing — pause to replace")).not.toBeInTheDocument();
  });

  it("does not block a Side B row while Side A is playing", async () => {
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);
    const user = userEvent.setup();
    await user.click(button("Play"));
    await act(flush);
    act(() => h.cors.canPlay());
    expect(replaceButton("Song 3")).toHaveAttribute("aria-disabled", "false");
  });

  it("keeps the track and shows a neutral row message when the request fails", async () => {
    const user = userEvent.setup();
    replaceMock.mockRejectedValueOnce(new sideBApi.SideBUnavailableError());
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);

    await user.click(replaceButton("Song 3"));

    expect(await screen.findByText(SIDE_B_REPLACE_FAILED_MESSAGE)).toBeInTheDocument();
    expect(within(rows()[0]).getByText(SIDE_B_REPLACE_FAILED_MESSAGE)).toBeInTheDocument();
    expect(SIDE_B_REPLACE_FAILED_MESSAGE).not.toMatch(/error|fail|unable|sorry/i);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(titles()).toEqual(["Song 3", "Song 6"]);
    expect(replaceButton("Song 3")).toHaveAttribute("aria-disabled", "false");
  });

  it("drops an answer for a Side B that changed while the request ran", async () => {
    const user = userEvent.setup();
    const pending = deferred<ReplaceSideBResponse>();
    replaceMock.mockReturnValueOnce(pending.promise);
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);

    await user.click(replaceButton("Song 3"));
    await user.click(button("Clear Side B"));
    await act(async () => pending.resolve(replacement("20")));

    expect(screen.queryByRole("list", { name: "Side B tracklist" })).not.toBeInTheDocument();
    expect(screen.queryByText("Song 20")).not.toBeInTheDocument();
  });

  it("drops the answer when the track started to play meanwhile", async () => {
    const pending = deferred<ReplaceSideBResponse>();
    replaceMock.mockReturnValueOnce(pending.promise);
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);
    const user = userEvent.setup();
    await user.click(replaceButton("Song 3"));
    await playSideB();

    await act(async () => pending.resolve(replacement("20")));

    expect(titles()).toEqual(["Song 3", "Song 6"]);
    expect(screen.queryByText(SIDE_B_REPLACE_FAILED_MESSAGE)).not.toBeInTheDocument();
  });

  it("explains a catalog replacement with the fallback line of its response", async () => {
    const user = userEvent.setup();
    replaceMock.mockResolvedValue(
      replacement("20", {
        entry: entry("20", "Mood match.", "catalog"),
        fallback_reason: "live_timeout",
      }),
    );
    render(<Harness initial={withSides(["1"], [entry("3", "n", "live"), entry("6", "n", "live")])} />);

    await user.click(replaceButton("Song 6"));
    await screen.findByText("Song 20");

    expect(
      screen.getByText("Live search was slow or busy, so these come from our mood catalog."),
    ).toBeInTheDocument();
  });
});

/** An entry whose URL was stamped as resolved just now, as the API does. */
const freshEntry = (id: string, note = `Because of ${id}.`): SideBEntry => ({
  track: track(id, {
    playback: {
      type: "stream",
      url: `https://cdn.test/${id}.mp3`,
      resolvedAt: HARNESS_START_TIME,
    },
  }),
  explainability_note: note,
  origin: "live",
});

const playButton = (title: string) => button(`Play ${title}`);
const row = (title: string) => rows().find((r) => within(r).queryByText(title) !== null) as HTMLElement;
const playerStatus = () => screen.getByText(/^Track \d+ of \d+$/).textContent;

describe("SideBPanel: play from the list", () => {
  it("gives every row a button named Play <title>", () => {
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);
    expect(playButton("Song 3")).toHaveAttribute("aria-disabled", "false");
    expect(playButton("Song 6")).toHaveAttribute("aria-disabled", "false");
  });

  it("flips from Side A to Side B and starts at the row's index", async () => {
    render(<Harness initial={withSides(["1", "2"], [freshEntry("3"), freshEntry("6"), freshEntry("7")])} />);
    expect(button("Flip to Side B")).toBeInTheDocument();

    fireEvent.click(playButton("Song 6"));

    expect(button("Flip to Side A")).toBeInTheDocument();
    expect(playerStatus()).toBe("Track 2 of 3");
    expect(h.cors.src).toBe("https://cdn.test/6.mp3");
  });

  it("calls audio.play() inside the click when the URL is fresh, with no request first", () => {
    render(<Harness initial={withSides(["1"], [freshEntry("3"), freshEntry("6")])} />);

    fireEvent.click(playButton("Song 6"));

    expect(h.cors.playCalls).toBe(1);
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it("resolves the URL first when it was not resolved recently", async () => {
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);

    fireEvent.click(playButton("Song 6"));

    expect(h.audios).toHaveLength(0);
    expect(h.resolve).toHaveBeenCalledWith(["dz_6"]);
    await act(flush);
    expect(h.cors.playCalls).toBe(1);
    expect(h.cors.src).toContain("dz_6/fresh.mp3");
  });

  it("marks the playing row with visible text and aria-current, and turns its button into a pause", async () => {
    render(<Harness initial={withSides(["1"], [freshEntry("3"), freshEntry("6")])} />);
    const user = userEvent.setup();
    await user.click(playButton("Song 6"));
    act(() => h.cors.canPlay());

    const playing = row("Song 6");
    expect(within(playing).getByText("Playing")).toBeVisible();
    expect(playing).toHaveAttribute("aria-current", "true");
    expect(within(playing).getByRole("button", { name: "Pause Song 6" })).toBeInTheDocument();
    expect(within(playing).queryByRole("button", { name: "Play Song 6" })).not.toBeInTheDocument();
    const other = row("Song 3");
    expect(other).not.toHaveAttribute("aria-current");
    expect(within(other).queryByText("Playing")).not.toBeInTheDocument();
    expect(within(other).getByRole("button", { name: "Play Song 3" })).toBeInTheDocument();

    await user.click(button("Pause Song 6"));
    expect(h.cors.paused).toBe(true);
    expect(within(row("Song 6")).queryByText("Playing")).not.toBeInTheDocument();
    expect(row("Song 6")).not.toHaveAttribute("aria-current");
    expect(playButton("Song 6")).toBeInTheDocument();

    // Play resumes the same track from where it stopped.
    await user.click(playButton("Song 6"));
    expect(h.cors.paused).toBe(false);
    expect(within(row("Song 6")).getByText("Playing")).toBeInTheDocument();
  });

  it("moves the indicator when another row is played", async () => {
    render(<Harness initial={withSides(["1"], [freshEntry("3"), freshEntry("6")])} />);
    const user = userEvent.setup();
    await user.click(playButton("Song 3"));
    act(() => h.cors.canPlay());
    expect(row("Song 3")).toHaveAttribute("aria-current", "true");

    await user.click(playButton("Song 6"));

    expect(row("Song 3")).not.toHaveAttribute("aria-current");
    expect(row("Song 6")).toHaveAttribute("aria-current", "true");
    expect(playerStatus()).toBe("Track 2 of 2");
  });

  it("does not mark any row as playing while Side A plays", async () => {
    render(<Harness initial={withSides(["1"], [freshEntry("3"), freshEntry("6")])} />);
    const user = userEvent.setup();
    await user.click(button("Play"));
    await act(flush);
    act(() => h.cors.canPlay());

    expect(screen.queryByText("Playing")).not.toBeInTheDocument();
    expect(rows().some((r) => r.hasAttribute("aria-current"))).toBe(false);
  });

  it("shows Unavailable and disables the play button for a track with no playable URL", async () => {
    render(
      <Harness
        initial={withSides(["1"], [entry("3", "n", "catalog", { playback: UNAVAILABLE_PLAYBACK }), freshEntry("6")])}
      />,
    );
    const user = userEvent.setup();

    const unavailable = row("Song 3");
    expect(within(unavailable).getByText("Unavailable")).toBeVisible();
    const disabled = playButton("Song 3");
    expect(disabled).toHaveAttribute("aria-disabled", "true");
    expect(disabled).not.toBeDisabled();
    expect(disabled).toHaveAccessibleDescription("Unavailable — this track can't be played right now");
    await user.click(disabled);
    expect(button("Flip to Side B")).toBeInTheDocument();
    expect(h.audios).toHaveLength(0);
    expect(within(row("Song 6")).queryByText("Unavailable")).not.toBeInTheDocument();
  });

  it("shows Unavailable for a track that was skipped because it failed to load", async () => {
    render(<Harness initial={withSides(["1"], [entry("3"), entry("6")])} />);
    const user = userEvent.setup();
    await user.click(playButton("Song 3"));
    await act(flush);
    act(() => {
      h.cors.fail();
      h.plain.fail();
    });
    await act(flush);

    expect(within(row("Song 3")).getByText("Unavailable")).toBeVisible();
    expect(playButton("Song 3")).toHaveAttribute("aria-disabled", "true");
    expect(notices()).toHaveTextContent("Skipped “Song 3”: it couldn't be loaded.");
    expect(within(row("Song 6")).queryByText("Unavailable")).not.toBeInTheDocument();
  });

  it("disables every play button while offline, with the reason", () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    render(<Harness initial={withSides(["1"], [freshEntry("3")])} />);
    const offline = playButton("Song 3");
    expect(offline).toHaveAttribute("aria-disabled", "true");
    expect(offline).toHaveAccessibleDescription("Offline — playback needs a connection");
    fireEvent.click(offline);
    expect(h.audios).toHaveLength(0);
  });

  it("keeps Side A's place through flip-and-play, and flipping back returns to it", async () => {
    render(<Harness initial={withSides(["1", "2"], [freshEntry("3"), freshEntry("6")])} />);
    const user = userEvent.setup();
    await user.click(button("Play"));
    await act(flush);
    act(() => h.cors.canPlay());
    await user.click(button("Next track"));
    await act(flush);
    act(() => h.cors.canPlay());
    act(() => h.cors.tick(30));
    expect(playerStatus()).toBe("Track 2 of 2");

    await user.click(playButton("Song 6"));
    act(() => h.cors.canPlay());
    expect(button("Flip to Side A")).toBeInTheDocument();
    expect(playerStatus()).toBe("Track 2 of 2");
    await user.click(button("Flip to Side A"));
    await act(flush);

    expect(screen.getByText("Side A", { selector: "p" })).toBeInTheDocument();
    expect(playerStatus()).toBe("Track 2 of 2");
    expect(screen.getByText("00:30 / 03:20")).toBeInTheDocument();
  });
});

describe("SideBPanel: the main player follows Side B", () => {
  const flipAndPlay = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(button("Flip to Side B"));
    await user.click(button("Play"));
  };

  it("plays the Side B tracks in list order", async () => {
    render(<Harness initial={withSides(["1"], [freshEntry("3"), freshEntry("6"), freshEntry("7")])} />);
    const user = userEvent.setup();

    await flipAndPlay(user);
    expect(h.cors.src).toBe("https://cdn.test/3.mp3");
    act(() => h.cors.canPlay());
    await user.click(button("Next track"));
    expect(h.cors.src).toBe("https://cdn.test/6.mp3");
    act(() => h.cors.canPlay());
    await user.click(button("Next track"));
    expect(h.cors.src).toBe("https://cdn.test/7.mp3");
  });

  it("plays the new Side B after a regenerate", async () => {
    recommendMock.mockResolvedValueOnce(
      makeSideBResponse({ side_b_tracks: [freshEntry("20"), freshEntry("21")] }),
    );
    render(<Harness initial={withSides(["1"], [freshEntry("3"), freshEntry("6")])} />);
    const user = userEvent.setup();

    await user.click(regenerate());
    await waitFor(() => expect(titles()).toEqual(["Song 20", "Song 21"]));
    await flipAndPlay(user);

    expect(h.cors.src).toBe("https://cdn.test/20.mp3");
    act(() => h.cors.canPlay());
    await user.click(button("Next track"));
    expect(h.cors.src).toBe("https://cdn.test/21.mp3");
    expect(screen.getByText("Track 2 of 2")).toBeInTheDocument();
  });

  it("plays the replacement in the replaced row's place", async () => {
    replaceMock.mockResolvedValueOnce({
      ...replacement("20"),
      entry: freshEntry("20", "Swapped in."),
    });
    render(<Harness initial={withSides(["1"], [freshEntry("3"), freshEntry("6"), freshEntry("7")])} />);
    const user = userEvent.setup();

    await user.click(replaceButton("Song 6"));
    await waitFor(() => expect(titles()).toEqual(["Song 3", "Song 20", "Song 7"]));
    await flipAndPlay(user);
    act(() => h.cors.canPlay());
    await user.click(button("Next track"));

    expect(h.cors.src).toBe("https://cdn.test/20.mp3");
    act(() => h.cors.canPlay());
    await user.click(button("Next track"));
    expect(h.cors.src).toBe("https://cdn.test/7.mp3");
  });

  it("plays a row of the list and the player shows the same track", async () => {
    render(<Harness initial={withSides(["1"], [freshEntry("3"), freshEntry("6")])} />);
    const user = userEvent.setup();

    await user.click(playButton("Song 6"));

    const player = screen.getByRole("region", { name: "Player" });
    expect(within(player).getByText("Song 6")).toBeInTheDocument();
    expect(within(player).getByText("Track 2 of 2")).toBeInTheDocument();
  });
});
