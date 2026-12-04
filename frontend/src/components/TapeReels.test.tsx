import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlayerEngine } from "../player/engine";
import { HUB_RADIUS, reelAngle, reelRadii } from "../player/reels";
import { flush, makeHarness, type PlayerHarness } from "../test/fakeAudio";
import { makeDesign, makeTrack } from "../test/fixtures";
import type { Track } from "../types/track";
import { REEL_RADIUS } from "./cassette/geometry";
import { TapePreview } from "./TapePreview";
import { TapeReels } from "./TapeReels";

const track = (n: number, duration_sec = 100): Track =>
  makeTrack({
    track_id: `dz_${n}`,
    title: `Song ${n}`,
    duration_sec,
    playback: { type: "stream", url: `https://old.test/${n}.mp3` },
  });

let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let requestFrame: ReturnType<typeof vi.fn>;
let cancelFrame: ReturnType<typeof vi.fn>;

function runFrame(time = 0) {
  const pending = [...frames.values()];
  frames.clear();
  act(() => pending.forEach((callback) => callback(time)));
}

function stubReducedMotion(reduce: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches: reduce,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", vi.fn(() => query));
  return {
    set(value: boolean) {
      query.matches = value;
      act(() => listeners.forEach((listener) => listener()));
    },
  };
}

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
}

/** The tape is on the deck and loaded, but not started yet. */
async function loadedEngine(): Promise<{ engine: PlayerEngine; h: PlayerHarness }> {
  const tracks = [track(1), track(2)];
  const h = makeHarness(tracks);
  const engine = new PlayerEngine(h.deps);
  engine.setSides(tracks, [track(11)]);
  engine.play();
  await flush();
  h.cors.canPlay(100);
  return { engine, h };
}

const hubs = () => Array.from(document.querySelectorAll<HTMLElement>("[data-reel=hub]"));
const packs = () => Array.from(document.querySelectorAll<HTMLElement>("[data-reel=pack]"));
const rotation = (element: HTMLElement) => element.style.transform;

beforeEach(() => {
  frames = new Map();
  nextFrame = 0;
  requestFrame = vi.fn((callback: FrameRequestCallback) => {
    nextFrame += 1;
    frames.set(nextFrame, callback);
    return nextFrame;
  });
  cancelFrame = vi.fn((id: number) => void frames.delete(id));
  vi.stubGlobal("requestAnimationFrame", requestFrame);
  vi.stubGlobal("cancelAnimationFrame", cancelFrame);
  stubReducedMotion(false);
  setVisibility("visible");
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "visibilityState");
});

describe("TapeReels without a player", () => {
  it("draws two still reels and never starts a frame loop", () => {
    render(<TapeReels accent="bg-amber-400" />);
    expect(hubs()).toHaveLength(2);
    expect(packs()).toHaveLength(2);
    expect(requestFrame).not.toHaveBeenCalled();
  });
});

describe("TapeReels with a player", () => {
  it("starts the frame loop while the tape plays", async () => {
    const { engine } = await loadedEngine();
    render(<TapeReels accent="x" engine={engine} />);
    expect(requestFrame).toHaveBeenCalledTimes(1);
    runFrame();
    runFrame();
    expect(requestFrame).toHaveBeenCalledTimes(3);
    expect(frames.size).toBe(1);
  });

  it("does not start a loop for a tape that is not playing, but still draws it once", async () => {
    const { engine, h } = await loadedEngine();
    engine.pause();
    h.cors.currentTime = 2;
    render(<TapeReels accent="x" engine={engine} />);

    expect(requestFrame).not.toHaveBeenCalled();
    expect(rotation(hubs()[0])).toBe(`rotate(${-reelAngle(2)}deg)`);
  });

  it("stops the loop when the tape pauses, and starts it again on Play", async () => {
    const { engine } = await loadedEngine();
    render(<TapeReels accent="x" engine={engine} />);
    expect(frames.size).toBe(1);

    act(() => engine.pause());
    expect(frames.size).toBe(0);
    expect(cancelFrame).toHaveBeenCalled();

    const calls = requestFrame.mock.calls.length;
    act(() => engine.play());
    expect(requestFrame.mock.calls.length).toBe(calls + 1);
    expect(frames.size).toBe(1);
  });

  it("turns both reels from currentTime, at the same constant speed", async () => {
    const { engine, h } = await loadedEngine();
    render(<TapeReels accent="x" engine={engine} />);

    h.cors.currentTime = 1;
    runFrame();
    const one = rotation(hubs()[0]);
    h.cors.currentTime = 2;
    runFrame();

    expect(one).toBe(`rotate(${-reelAngle(1)}deg)`);
    expect(rotation(hubs()[0])).toBe(`rotate(${-reelAngle(2)}deg)`);
    expect(rotation(hubs()[1])).toBe(rotation(hubs()[0]));
  });

  it("holds the reels still while paused: the same time draws the same angle", async () => {
    const { engine, h } = await loadedEngine();
    h.cors.currentTime = 3;
    render(<TapeReels accent="x" engine={engine} />);
    runFrame();
    const playing = rotation(hubs()[0]);

    act(() => engine.pause());
    runFrame();
    expect(rotation(hubs()[0])).toBe(playing);
  });

  it("shrinks the supply pack and grows the take-up pack with the time played on the side", async () => {
    const { engine, h } = await loadedEngine();
    render(<TapeReels accent="x" engine={engine} />);

    h.cors.currentTime = 0;
    runFrame();
    const start = reelRadii(0, 200);
    expect(packs()[0].style.transform).toBe(`scale(${start.supply})`);
    expect(packs()[1].style.transform).toBe(`scale(${start.takeUp})`);

    h.cors.currentTime = 80;
    runFrame();
    const later = reelRadii(80, 200);
    expect(packs()[0].style.transform).toBe(`scale(${later.supply})`);
    expect(packs()[1].style.transform).toBe(`scale(${later.takeUp})`);
    expect(later.supply).toBeLessThan(start.supply);
    expect(later.takeUp).toBeGreaterThan(start.takeUp);
  });

  it("sizes the hub from the hub radius", async () => {
    const { engine } = await loadedEngine();
    render(<TapeReels accent="x" engine={engine} />);
    const disc = hubs()[0].querySelector("circle")!;
    expect(Number(disc.getAttribute("r"))).toBeCloseTo(HUB_RADIUS * REEL_RADIUS, 5);
  });

  it("runs while scrubbing a paused tape, and turns back when rewinding", async () => {
    const { engine, h } = await loadedEngine();
    h.cors.currentTime = 10;
    act(() => engine.pause());
    render(<TapeReels accent="x" engine={engine} />);
    expect(requestFrame).not.toHaveBeenCalled();

    act(() => engine.startScrub("rewind"));
    expect(frames.size).toBe(1);
    runFrame();
    expect(rotation(hubs()[0])).toBe(`rotate(${-reelAngle(h.cors.currentTime)}deg)`);

    act(() => engine.stopScrub());
    expect(frames.size).toBe(0);
  });

  it("stops while the tab is hidden and resumes when it shows again", async () => {
    const { engine } = await loadedEngine();
    render(<TapeReels accent="x" engine={engine} />);
    expect(frames.size).toBe(1);

    setVisibility("hidden");
    expect(frames.size).toBe(0);
    setVisibility("visible");
    expect(frames.size).toBe(1);
  });

  it("stops the loop on unmount", async () => {
    const { engine } = await loadedEngine();
    const { unmount } = render(<TapeReels accent="x" engine={engine} />);
    unmount();
    expect(frames.size).toBe(0);
  });

  it("repaints when the player changes while stopped, for example after a flip", async () => {
    const { engine, h } = await loadedEngine();
    h.cors.currentTime = 6;
    act(() => engine.pause());
    render(<TapeReels accent="x" engine={engine} />);
    const before = packs()[0].style.transform;

    act(() => engine.flip());

    expect(requestFrame).not.toHaveBeenCalled();
    expect(packs()[0].style.transform).not.toBe(before);
    expect(rotation(hubs()[0])).toBe(`rotate(${-reelAngle(0)}deg)`);
  });

  describe("with reduced motion", () => {
    it("does not spin or run a frame loop, and shows a progress bar", async () => {
      stubReducedMotion(true);
      const { engine, h } = await loadedEngine();
      h.cors.currentTime = 50;
      render(<TapeReels accent="x" engine={engine} />);

      expect(requestFrame).not.toHaveBeenCalled();
      expect(screen.getByTestId("reel-progress")).toBeInTheDocument();
      expect(rotation(hubs()[0])).toBe("");
      const bar = screen.getByTestId("reel-progress").firstElementChild as HTMLElement;
      expect(bar.style.transform).toBe("scaleX(0.25)");
    });

    it("moves the bar with the playhead through player updates, not frames", async () => {
      stubReducedMotion(true);
      const { engine, h } = await loadedEngine();
      render(<TapeReels accent="x" engine={engine} />);
      const bar = screen.getByTestId("reel-progress").firstElementChild as HTMLElement;

      act(() => h.cors.tick(100));
      expect(bar.style.transform).toBe("scaleX(0.5)");
      expect(requestFrame).not.toHaveBeenCalled();
    });

    it("has no progress bar without reduced motion", async () => {
      const { engine } = await loadedEngine();
      render(<TapeReels accent="x" engine={engine} />);
      expect(screen.queryByTestId("reel-progress")).not.toBeInTheDocument();
    });

    it("switches between the spin and the bar when the preference changes", async () => {
      const motion = stubReducedMotion(false);
      const { engine } = await loadedEngine();
      render(<TapeReels accent="x" engine={engine} />);
      expect(frames.size).toBe(1);

      motion.set(true);
      expect(frames.size).toBe(0);
      expect(screen.getByTestId("reel-progress")).toBeInTheDocument();

      motion.set(false);
      expect(frames.size).toBe(1);
      expect(screen.queryByTestId("reel-progress")).not.toBeInTheDocument();
    });
  });
});

describe("TapePreview with a player", () => {
  it("keeps the drawing hidden from assistive technology and animates its reels", async () => {
    const { engine } = await loadedEngine();
    const { container } = render(<TapePreview design={makeDesign({ shell: "neon" })} engine={engine} />);
    expect(container.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
    expect(container.querySelector("figure")).toHaveAttribute("data-shell", "neon");
    expect(frames.size).toBe(1);
  });
});
