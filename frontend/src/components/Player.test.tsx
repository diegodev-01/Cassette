import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TAPE_DESIGN } from "../domain/design";
import { UNAVAILABLE_PLAYBACK } from "../domain/trackMeta";
import { HISS_STORAGE_KEY, localStorageHiss } from "../player/hissPreference";
import { SCRUB_INTERVAL_MS, SCRUB_STEP_SEC } from "../player/engine";
import { flush, makeHarness, type PlayerHarness } from "../test/fakeAudio";
import { makeTrack } from "../test/fixtures";
import type { Track } from "../types/track";
import { OFFLINE_MESSAGE, PREVIEW_LABEL, Player } from "./Player";

const track = (n: number, overrides: Partial<Track> = {}) =>
  makeTrack({
    track_id: `dz_${n}`,
    title: `Song ${n}`,
    artist: `Artist ${n}`,
    duration_sec: 200,
    playback: { type: "stream", url: `https://old.test/${n}.mp3` },
    ...overrides,
  });

const preview = (n: number) =>
  track(n, { playback: { type: "preview", url: `https://old.test/${n}.mp3` }, duration_sec: 224 });

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const notices = () => screen.getByRole("status", { name: "Player notices" });

function setOnline(online: boolean) {
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(online);
}

let h: PlayerHarness;

function renderPlayer(sideA: Track[], sideB: Track[] = []) {
  h = makeHarness([...sideA, ...sideB]);
  return render(<Player design={DEFAULT_TAPE_DESIGN} sideA={sideA} sideB={sideB} deps={h.deps} />);
}

async function pressPlay() {
  fireEvent.click(button("Play"));
  await act(flush);
}

async function load(duration = 200) {
  await pressPlay();
  act(() => h.cors.canPlay(duration));
}

beforeEach(() => {
  setOnline(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Player", () => {
  it("shows the transport as buttons with accessible names, with one Play/Pause toggle", () => {
    renderPlayer([track(1)]);
    for (const name of ["Previous track", "Rewind", "Play", "Fast-forward", "Next track"]) {
      expect(button(name)).toBeInTheDocument();
    }
    // Stopped, the toggle is "Play". There is no separate Pause button.
    expect(screen.queryByRole("button", { name: "Pause" })).not.toBeInTheDocument();
  });

  it("shows the current track, its badge and the time over the playable length", () => {
    renderPlayer([track(1)]);
    expect(screen.getByText("Song 1")).toBeInTheDocument();
    expect(screen.getByText("Artist 1")).toBeInTheDocument();
    expect(screen.getByText("via Deezer")).toBeInTheDocument();
    expect(screen.getByText("00:00 / 03:20")).toBeInTheDocument();
    expect(screen.queryByText(PREVIEW_LABEL)).not.toBeInTheDocument();
  });

  it("labels a preview track '30s preview' and counts 30 seconds", () => {
    renderPlayer([preview(1)]);
    expect(screen.getByText("30s preview")).toBeInTheDocument();
    expect(screen.getByText("00:00 / 00:30")).toBeInTheDocument();
  });

  it("switches to the measured length once the audio reports it", async () => {
    renderPlayer([preview(1)]);
    await load(29.4);
    act(() => h.cors.tick(12));
    expect(screen.getByText("00:12 / 00:29")).toBeInTheDocument();
  });

  it("says there is nothing to play, and disables Play, with no tracks", () => {
    renderPlayer([]);
    expect(screen.getByText("Add a track to Side A to play it.")).toBeInTheDocument();
    expect(button("Play")).toBeDisabled();
  });

  it("shows side progress from playable lengths", async () => {
    renderPlayer([preview(1), track(2, { duration_sec: 90 })]);
    const bar = screen.getByRole("progressbar", { name: "Side progress" });
    expect(bar).toHaveAttribute("aria-valuemax", "120");
    await load(30);
    act(() => h.cors.tick(15));
    expect(bar).toHaveAttribute("aria-valuenow", "15");
    expect(bar).toHaveAttribute("aria-valuetext", "00:15 of 02:00");
  });

  describe("Play and Pause", () => {
    it("does not create the AudioContext until Play is pressed", async () => {
      renderPlayer([track(1), track(2)]);
      fireEvent.click(button("Next track"));
      fireEvent.click(button("Previous track"));
      await act(flush);
      expect(h.createAudioContext).not.toHaveBeenCalled();

      fireEvent.click(button("Play"));
      expect(h.createAudioContext).toHaveBeenCalledTimes(1);
      expect(h.ctx.resumeCalls).toBe(1);
    });

    it("is one toggle: its name and data-state follow the player, and it never sets aria-pressed", async () => {
      renderPlayer([track(1)]);
      expect(button("Play")).toHaveAttribute("data-state", "stopped");
      expect(button("Play")).not.toHaveAttribute("aria-pressed");
      expect(screen.queryByRole("button", { name: "Pause" })).not.toBeInTheDocument();

      await load();
      expect(button("Pause")).toHaveAttribute("data-state", "playing");
      expect(button("Pause")).not.toHaveAttribute("aria-pressed");
      expect(screen.queryByRole("button", { name: "Play" })).not.toBeInTheDocument();

      fireEvent.click(button("Pause"));
      expect(button("Play")).toHaveAttribute("data-state", "paused");
      expect(button("Play")).not.toHaveAttribute("aria-pressed");
      expect(screen.queryByRole("button", { name: "Pause" })).not.toBeInTheDocument();

      fireEvent.click(button("Play"));
      expect(button("Pause")).toHaveAttribute("data-state", "playing");
    });

    it("keeps the same button element across the label switch, so focus stays on it", async () => {
      renderPlayer([track(1)]);
      const toggle = button("Play");
      toggle.focus();
      await load();
      expect(button("Pause")).toBe(toggle);
      expect(toggle).toHaveFocus();
    });

    it("switches the icon between play and pause", async () => {
      renderPlayer([track(1)]);
      const iconOf = () => button(/play|pause/i).querySelector("svg")!.innerHTML;
      const stopped = iconOf();
      await load();
      expect(iconOf()).not.toBe(stopped);
      fireEvent.click(button("Pause"));
      expect(iconOf()).toBe(stopped);
    });

    it("starts and stops with Space and Enter like any native button", async () => {
      const user = userEvent.setup();
      renderPlayer([track(1)]);
      button("Play").focus();
      await user.keyboard("{Enter}");
      await act(flush);
      act(() => h.cors.canPlay(200));
      expect(button("Pause")).toHaveAttribute("data-state", "playing");
      await user.keyboard(" ");
      expect(button("Play")).toHaveAttribute("data-state", "paused");
    });

    it("moves between tracks with Next and Previous, disabling them at the ends", async () => {
      renderPlayer([track(1), track(2)]);
      expect(button("Previous track")).toBeDisabled();

      fireEvent.click(button("Next track"));
      expect(screen.getByText("Song 2")).toBeInTheDocument();
      expect(button("Next track")).toBeDisabled();
      expect(button("Previous track")).toBeEnabled();

      fireEvent.click(button("Previous track"));
      expect(screen.getByText("Song 1")).toBeInTheDocument();
    });

    it("advances to the next track when one ends", async () => {
      renderPlayer([track(1), track(2)]);
      await load();
      act(() => h.cors.finish());
      await act(flush);
      expect(screen.getByText("Song 2")).toBeInTheDocument();
      expect(screen.getByText("Track 2 of 2")).toBeInTheDocument();
    });
  });

  describe("notices", () => {
    it("announces a skipped track in a polite live region", async () => {
      renderPlayer([track(1), track(2, { playback: UNAVAILABLE_PLAYBACK }), track(3)]);
      await load();
      act(() => h.cors.finish());
      await act(flush);

      expect(notices()).toHaveAttribute("aria-live", "polite");
      expect(notices()).toHaveTextContent("Skipped “Song 2”: it's unavailable.");
    });

    it("announces a failed load", async () => {
      renderPlayer([track(1)]);
      h.resolve.mockResolvedValue([]);
      await pressPlay();
      expect(notices()).toHaveTextContent("Skipped “Song 1”: it couldn't be loaded.");
    });

    it("does not change on time updates", async () => {
      renderPlayer([track(1)]);
      await load();
      const changes = vi.fn();
      const observer = new MutationObserver(changes);
      observer.observe(notices(), { childList: true, subtree: true, characterData: true, attributes: true });

      for (let time = 1; time <= 20; time += 1) act(() => h.cors.tick(time));
      await act(flush);

      expect(changes).not.toHaveBeenCalled();
      expect(screen.getByText("00:20 / 03:20")).toBeInTheDocument();
      observer.disconnect();
    });
  });

  describe("hold to scrub", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    async function loadWithFakeTimers() {
      fireEvent.click(button("Play"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      act(() => h.cors.canPlay(200));
      act(() => {
        h.cors.currentTime = 20;
      });
    }

    const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

    it("is disabled until a track has loaded", () => {
      renderPlayer([track(1)]);
      expect(button("Rewind")).toBeDisabled();
      expect(button("Fast-forward")).toBeDisabled();
    });

    it("fast-forwards by 2s every 100ms while the pointer is held, and stops on release", async () => {
      renderPlayer([track(1)]);
      await loadWithFakeTimers();

      fireEvent.pointerDown(button("Fast-forward"), { button: 0 });
      expect(button("Fast-forward")).toHaveAttribute("aria-pressed", "true");
      expect(h.cors.currentTime).toBe(20 + SCRUB_STEP_SEC);
      advance(SCRUB_INTERVAL_MS * 5);
      expect(h.cors.currentTime).toBe(20 + SCRUB_STEP_SEC * 6);

      fireEvent.pointerUp(button("Fast-forward"));
      advance(1000);
      expect(h.cors.currentTime).toBe(20 + SCRUB_STEP_SEC * 6);
      expect(button("Fast-forward")).toHaveAttribute("aria-pressed", "false");
    });

    it("rewinds while the pointer is held, and never goes below zero", async () => {
      renderPlayer([track(1)]);
      await loadWithFakeTimers();

      fireEvent.pointerDown(button("Rewind"), { button: 0 });
      advance(SCRUB_INTERVAL_MS * 30);
      expect(h.cors.currentTime).toBe(0);
      fireEvent.pointerUp(button("Rewind"));
    });

    it("stops when the pointer is cancelled or capture is lost", async () => {
      renderPlayer([track(1)]);
      await loadWithFakeTimers();

      fireEvent.pointerDown(button("Rewind"), { button: 0 });
      fireEvent.pointerCancel(button("Rewind"));
      const at = h.cors.currentTime;
      advance(1000);
      expect(h.cors.currentTime).toBe(at);

      fireEvent.pointerDown(button("Rewind"), { button: 0 });
      fireEvent.lostPointerCapture(button("Rewind"));
      const later = h.cors.currentTime;
      advance(1000);
      expect(h.cors.currentTime).toBe(later);
    });

    it("ignores a press with a secondary mouse button", async () => {
      renderPlayer([track(1)]);
      await loadWithFakeTimers();
      fireEvent.pointerDown(button("Fast-forward"), { button: 2 });
      advance(500);
      expect(h.cors.currentTime).toBe(20);
    });

    it("scrubs while Space is held on the focused button, ignoring key repeat, and stops on keyup", async () => {
      renderPlayer([track(1)]);
      await loadWithFakeTimers();
      button("Fast-forward").focus();

      fireEvent.keyDown(button("Fast-forward"), { key: " " });
      expect(h.cors.currentTime).toBe(20 + SCRUB_STEP_SEC);
      fireEvent.keyDown(button("Fast-forward"), { key: " ", repeat: true });
      fireEvent.keyDown(button("Fast-forward"), { key: " ", repeat: true });
      advance(SCRUB_INTERVAL_MS * 2);
      expect(h.cors.currentTime).toBe(20 + SCRUB_STEP_SEC * 3);

      fireEvent.keyUp(button("Fast-forward"), { key: " " });
      advance(1000);
      expect(h.cors.currentTime).toBe(20 + SCRUB_STEP_SEC * 3);
    });

    it("scrubs back with Enter held on Rewind", async () => {
      renderPlayer([track(1)]);
      await loadWithFakeTimers();
      button("Rewind").focus();

      fireEvent.keyDown(button("Rewind"), { key: "Enter" });
      advance(SCRUB_INTERVAL_MS * 2);
      expect(h.cors.currentTime).toBe(20 - SCRUB_STEP_SEC * 3);
      fireEvent.keyUp(button("Rewind"), { key: "Enter" });
      expect(button("Rewind")).toHaveAttribute("aria-pressed", "false");
    });

    it("stops when the button loses focus while a key is held", async () => {
      renderPlayer([track(1)]);
      await loadWithFakeTimers();
      fireEvent.keyDown(button("Fast-forward"), { key: " " });
      fireEvent.blur(button("Fast-forward"));
      const at = h.cors.currentTime;
      advance(1000);
      expect(h.cors.currentTime).toBe(at);
    });

    it("ignores other keys", async () => {
      renderPlayer([track(1)]);
      await loadWithFakeTimers();
      fireEvent.keyDown(button("Fast-forward"), { key: "a" });
      advance(500);
      expect(h.cors.currentTime).toBe(20);
    });

    describe("when focus moves between the scrub buttons", () => {
      const BACK = 500 / SCRUB_INTERVAL_MS;

      // Testing Library waits on a real timer after each user-event call unless it sees a `jest`
      // global with fake timers. This gives it one backed by Vitest's fake timers.
      beforeEach(() => {
        vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
      });

      afterEach(() => {
        vi.unstubAllGlobals();
      });

      // `delay: null` skips user-event's own timer waits.
      const setupUser = () => userEvent.setup({ delay: null });

      async function holdFirstThenSecond(first: string, second: string, firstSign: 1 | -1, secondSign: 1 | -1) {
        const user = setupUser();
        renderPlayer([track(1)]);
        await loadWithFakeTimers();

        await user.pointer({ keys: "[MouseLeft>]", target: button(first) });
        expect(button(first)).toHaveFocus();
        await user.pointer({ keys: "[/MouseLeft]" });
        expect(button(first)).toHaveAttribute("aria-pressed", "false");
        const afterFirst = h.cors.currentTime;
        expect(afterFirst).toBe(20 + firstSign * SCRUB_STEP_SEC);

        // The press moves focus from the first button to the second and blurs the first.
        await user.pointer({ keys: "[MouseLeft>]", target: button(second) });
        expect(button(second)).toHaveFocus();
        expect(button(second)).toHaveAttribute("aria-pressed", "true");
        advance(500);

        const moved = (h.cors.currentTime - afterFirst) * secondSign;
        expect(moved).toBeGreaterThanOrEqual(SCRUB_STEP_SEC * BACK);
        expect(button(second)).toHaveAttribute("aria-pressed", "true");

        await user.pointer({ keys: "[/MouseLeft]" });
        expect(button(second)).toHaveAttribute("aria-pressed", "false");
        const at = h.cors.currentTime;
        advance(1000);
        expect(h.cors.currentTime).toBe(at);
      }

      it("keeps Rewind scrubbing after Fast-forward was held and released", async () => {
        await holdFirstThenSecond("Fast-forward", "Rewind", 1, -1);
      });

      it("keeps Fast-forward scrubbing after Rewind was held and released", async () => {
        await holdFirstThenSecond("Rewind", "Fast-forward", -1, 1);
      });

      it("stops a pointer-held scrub when focus tabs away from that button", async () => {
        const user = setupUser();
        renderPlayer([track(1)]);
        await loadWithFakeTimers();

        await user.pointer({ keys: "[MouseLeft>]", target: button("Rewind") });
        expect(button("Rewind")).toHaveAttribute("aria-pressed", "true");
        await user.tab();
        expect(button("Rewind")).not.toHaveFocus();
        expect(button("Rewind")).toHaveAttribute("aria-pressed", "false");

        const at = h.cors.currentTime;
        advance(1000);
        expect(h.cors.currentTime).toBe(at);
      });

      it("stops a key-held scrub when focus tabs away from that button", async () => {
        const user = setupUser();
        renderPlayer([track(1)]);
        await loadWithFakeTimers();

        button("Fast-forward").focus();
        await user.keyboard("{ >}");
        expect(button("Fast-forward")).toHaveAttribute("aria-pressed", "true");
        await user.tab();
        expect(button("Fast-forward")).not.toHaveFocus();
        expect(button("Fast-forward")).toHaveAttribute("aria-pressed", "false");

        const at = h.cors.currentTime;
        advance(1000);
        expect(h.cors.currentTime).toBe(at);
      });
    });

    it("moves one step for a click that has no pointer or key behind it", async () => {
      renderPlayer([track(1)]);
      await loadWithFakeTimers();
      fireEvent.click(button("Fast-forward"), { detail: 0 });
      expect(h.cors.currentTime).toBe(20 + SCRUB_STEP_SEC);
      advance(1000);
      expect(h.cors.currentTime).toBe(20 + SCRUB_STEP_SEC);
    });

    it("does not step again for the click that follows a mouse press", async () => {
      renderPlayer([track(1)]);
      await loadWithFakeTimers();
      fireEvent.pointerDown(button("Fast-forward"), { button: 0 });
      fireEvent.pointerUp(button("Fast-forward"));
      fireEvent.click(button("Fast-forward"), { detail: 1 });
      expect(h.cors.currentTime).toBe(20 + SCRUB_STEP_SEC);
    });
  });

  describe("offline", () => {
    it("disables Play with the message when the browser starts offline", () => {
      setOnline(false);
      renderPlayer([track(1)]);
      expect(button("Play")).toBeDisabled();
      expect(screen.getByText(OFFLINE_MESSAGE)).toBeInTheDocument();
      expect(button("Play")).toHaveAccessibleDescription(OFFLINE_MESSAGE);
      expect(OFFLINE_MESSAGE).toBe("Playback needs a connection — your tapes and labels are still here.");
    });

    it("disables Play on the offline event and enables it on the online event", () => {
      renderPlayer([track(1)]);
      expect(button("Play")).toBeEnabled();
      expect(screen.queryByText(OFFLINE_MESSAGE)).not.toBeInTheDocument();

      act(() => void window.dispatchEvent(new Event("offline")));
      expect(button("Play")).toBeDisabled();
      expect(screen.getByText(OFFLINE_MESSAGE)).toBeInTheDocument();

      act(() => void window.dispatchEvent(new Event("online")));
      expect(button("Play")).toBeEnabled();
      expect(screen.queryByText(OFFLINE_MESSAGE)).not.toBeInTheDocument();
    });

    it("keeps Pause available when the connection drops while playing", async () => {
      renderPlayer([track(1)]);
      await load();
      act(() => void window.dispatchEvent(new Event("offline")));
      expect(button("Pause")).toBeEnabled();
      fireEvent.click(button("Pause"));
      expect(button("Play")).toHaveAttribute("data-state", "paused");
      // Stopped again, Play is off with its reason.
      expect(button("Play")).toBeDisabled();
      expect(button("Play")).toHaveAccessibleDescription(OFFLINE_MESSAGE);
    });

    it("does not start playback or create the AudioContext while offline", () => {
      setOnline(false);
      renderPlayer([track(1)]);
      fireEvent.click(button("Play"));
      expect(h.createAudioContext).not.toHaveBeenCalled();
      expect(h.resolve).not.toHaveBeenCalled();
    });
  });

  describe("lifecycle", () => {
    it("closes the AudioContext on unmount", async () => {
      const { unmount } = renderPlayer([track(1)]);
      await load();
      unmount();
      expect(h.ctx.closeCalls).toBe(1);
    });

    it("follows the tracks prop", async () => {
      const { rerender } = renderPlayer([track(1)]);
      rerender(<Player design={DEFAULT_TAPE_DESIGN} sideA={[track(1), track(2)]} deps={h.deps} />);
      expect(screen.getByText("Track 1 of 2")).toBeInTheDocument();
    });

    it("still plays under React StrictMode, which mounts and unmounts effects once", async () => {
      h = makeHarness([track(1)]);
      render(
        <StrictMode>
          <Player design={DEFAULT_TAPE_DESIGN} sideA={[track(1)]} deps={h.deps} />
        </StrictMode>,
      );
      await load();
      expect(screen.getByRole("button", { name: "Pause" })).toHaveAttribute("data-state", "playing");
    });
  });

  describe("analog hiss toggle", () => {
    afterEach(() => window.localStorage.clear());

    const toggle = () => screen.getByRole("checkbox", { name: "Analog hiss" });

    it("is off by default", () => {
      renderPlayer([track(1)]);
      expect(toggle()).not.toBeChecked();
    });

    it("saves the choice when toggled", () => {
      renderPlayer([track(1)]);
      fireEvent.click(toggle());
      expect(toggle()).toBeChecked();
      expect(h.hiss.saved).toEqual([true]);
      fireEvent.click(toggle());
      expect(h.hiss.saved).toEqual([true, false]);
    });

    it("keeps the choice in localStorage across visits", () => {
      h = makeHarness([track(1)]);
      const deps = { ...h.deps, hiss: localStorageHiss() };
      const first = render(<Player design={DEFAULT_TAPE_DESIGN} sideA={[track(1)]} deps={deps} />);
      fireEvent.click(toggle());
      expect(window.localStorage.getItem(HISS_STORAGE_KEY)).toBe("1");
      first.unmount();

      render(<Player design={DEFAULT_TAPE_DESIGN} sideA={[track(1)]} deps={{ ...h.deps, hiss: localStorageHiss() }} />);
      expect(toggle()).toBeChecked();
    });

    it("starts the hiss only while playing", async () => {
      renderPlayer([track(1)]);
      fireEvent.click(toggle());
      expect(h.contexts).toHaveLength(0);
      await load();
      expect(h.ctx.nodesOf("buffer-source").filter((node) => node.loop && node.started > 0)).toHaveLength(1);
    });
  });

  describe("decorative meter and page lifecycle", () => {
    it("shows the decorative meter", () => {
      renderPlayer([track(1)]);
      expect(screen.getByText("Decorative meter")).toBeInTheDocument();
    });

    it("puts the AudioContext to sleep when the page is hidden, and wakes it when a playing page returns", async () => {
      renderPlayer([track(1)]);
      await load();

      act(() => void window.dispatchEvent(new Event("pagehide")));
      expect(h.ctx.suspendCalls).toBe(1);

      act(() => void window.dispatchEvent(new Event("pageshow")));
      expect(h.ctx.state).toBe("running");
    });

    it("does not wake the context for a page that returns while paused", async () => {
      renderPlayer([track(1)]);
      await load();
      fireEvent.click(button("Pause"));
      act(() => void window.dispatchEvent(new Event("pagehide")));
      act(() => void window.dispatchEvent(new Event("pageshow")));
      expect(h.ctx.state).toBe("suspended");
    });
  });

  describe("A/B flip", () => {
    const sideB = [track(11), track(12)];

    it("shows the current side and is disabled, labelled 'No Side B', without a Side B", () => {
      renderPlayer([track(1)]);
      expect(screen.getByText("Side A", { selector: "p" })).toBeInTheDocument();

      const flip = button("No Side B");
      expect(flip).toHaveAttribute("aria-disabled", "true");
      expect(flip).toBeVisible();
      expect(flip).toHaveTextContent("No Side B");
    });

    it("stays focusable and does nothing when pressed without a Side B", async () => {
      renderPlayer([track(1)]);
      await load();
      const flip = button("No Side B");
      flip.focus();
      expect(flip).toHaveFocus();

      fireEvent.click(flip);

      expect(screen.getByText("Side A", { selector: "p" })).toBeInTheDocument();
      expect(screen.getByText("Song 1")).toBeInTheDocument();
      expect(button("Pause")).toHaveAttribute("data-state", "playing");
    });

    it("offers to flip to Side B when there is one", () => {
      renderPlayer([track(1)], sideB);
      expect(button("Flip to Side B")).toHaveAttribute("aria-disabled", "false");
      expect(screen.queryByText("No Side B")).not.toBeInTheDocument();
    });

    it("flips to Side B and back, showing the side and its tracks", async () => {
      renderPlayer([track(1)], sideB);
      await load();

      fireEvent.click(button("Flip to Side B"));
      await act(flush);
      act(() => h.cors.canPlay());
      expect(screen.getByText("Side B", { selector: "p" })).toBeInTheDocument();
      expect(screen.getByText("Song 11")).toBeInTheDocument();
      expect(screen.getByText("Track 1 of 2")).toBeInTheDocument();
      expect(button("Pause")).toHaveAttribute("data-state", "playing");

      fireEvent.click(button("Flip to Side A"));
      await act(flush);
      expect(screen.getByText("Side A", { selector: "p" })).toBeInTheDocument();
      expect(screen.getByText("Song 1")).toBeInTheDocument();
    });

    it("returns to Side A when Side B is cleared", async () => {
      const { rerender } = renderPlayer([track(1)], sideB);
      fireEvent.click(button("Flip to Side B"));
      expect(screen.getByText("Side B", { selector: "p" })).toBeInTheDocument();

      rerender(<Player design={DEFAULT_TAPE_DESIGN} sideA={[track(1)]} sideB={[]} deps={h.deps} />);

      expect(screen.getByText("Side A", { selector: "p" })).toBeInTheDocument();
      expect(button("No Side B")).toBeInTheDocument();
    });

    it("shows the cassette with the shell of the design", () => {
      const { container } = render(
        <Player design={{ ...DEFAULT_TAPE_DESIGN, shell: "gold" }} sideA={[track(1)]} deps={makeHarness([track(1)]).deps} />,
      );
      expect(container.querySelector("figure")).toHaveAttribute("data-shell", "gold");
    });
  });
});
