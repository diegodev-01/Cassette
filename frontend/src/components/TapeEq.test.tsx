import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlayerEngine } from "../player/engine";
import { flush, makeHarness, type PlayerHarness } from "../test/fakeAudio";
import { makeTrack } from "../test/fixtures";
import {
  EQ_BAR_COUNT,
  EQ_REST_LEVEL,
  EQ_STATIC_LEVELS,
  TapeEq,
  barLevel,
  clockLevel,
} from "./TapeEq";

let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let requestFrame: ReturnType<typeof vi.fn>;
let cancelFrame: ReturnType<typeof vi.fn>;

/** Runs the animation frames that are waiting. Frames asked for during this run wait for the next. */
function runFrame(time = 1000) {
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

const bars = () => Array.from(screen.getByTestId("eq").children) as HTMLElement[];
const heights = () => bars().map((bar) => bar.style.height);

async function playingEngine(mode: "cors" | "synthetic" = "cors"): Promise<{ engine: PlayerEngine; h: PlayerHarness }> {
  const track = makeTrack({ playback: { type: "stream", url: "https://old.test/a.mp3" } });
  const h = makeHarness([track]);
  const engine = new PlayerEngine(h.deps);
  engine.setQueue([track]);
  engine.play();
  await flush();
  if (mode === "cors") {
    h.cors.canPlay();
  } else {
    h.cors.fail();
    h.plain.canPlay();
  }
  return { engine, h };
}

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

describe("TapeEq", () => {
  it("is labelled as decoration and hidden from assistive technology", async () => {
    const { engine } = await playingEngine();
    render(<TapeEq engine={engine} running />);
    expect(screen.getByText("Decorative meter")).toBeInTheDocument();
    expect(screen.getByTestId("eq")).toHaveAttribute("aria-hidden", "true");
    expect(bars()).toHaveLength(EQ_BAR_COUNT);
    expect(screen.queryByText(/analy[sz]er|spectrum|shows the music/i)).not.toBeInTheDocument();
  });

  it("does not run the frame loop while the player is not playing", async () => {
    const { engine } = await playingEngine();
    render(<TapeEq engine={engine} running={false} />);
    expect(requestFrame).not.toHaveBeenCalled();
    expect(new Set(heights())).toEqual(new Set([`${EQ_REST_LEVEL * 100}%`]));
  });

  it("starts the frame loop when playback starts and keeps asking for frames", async () => {
    const { engine } = await playingEngine();
    const { rerender } = render(<TapeEq engine={engine} running={false} />);
    rerender(<TapeEq engine={engine} running />);

    expect(requestFrame).toHaveBeenCalledTimes(1);
    runFrame();
    runFrame();
    expect(requestFrame).toHaveBeenCalledTimes(3);
  });

  it("stops the frame loop when playback pauses, and rests the bars", async () => {
    const { engine, h } = await playingEngine();
    h.ctx.nodesOf("analyser")[0].spectrum = 255;
    const { rerender } = render(<TapeEq engine={engine} running />);
    runFrame();
    expect(new Set(heights())).toEqual(new Set(["100%"]));

    rerender(<TapeEq engine={engine} running={false} />);

    expect(cancelFrame).toHaveBeenCalled();
    expect(frames.size).toBe(0);
    expect(new Set(heights())).toEqual(new Set([`${EQ_REST_LEVEL * 100}%`]));
  });

  it("stops when the tab is hidden and starts again when it is visible", async () => {
    const { engine } = await playingEngine();
    render(<TapeEq engine={engine} running />);
    expect(frames.size).toBe(1);

    setVisibility("hidden");
    expect(frames.size).toBe(0);
    const calls = requestFrame.mock.calls.length;
    runFrame();
    expect(requestFrame).toHaveBeenCalledTimes(calls);

    setVisibility("visible");
    expect(frames.size).toBe(1);
  });

  it("stops the loop on unmount", async () => {
    const { engine } = await playingEngine();
    const { unmount } = render(<TapeEq engine={engine} running />);
    unmount();
    expect(frames.size).toBe(0);
  });

  it("draws the music analyser in CORS mode", async () => {
    const { engine, h } = await playingEngine("cors");
    h.ctx.nodesOf("analyser")[0].spectrum = 128;
    render(<TapeEq engine={engine} running />);
    runFrame();
    expect(new Set(heights())).toEqual(new Set([`${Math.round((128 / 255) * 100)}%`]));
  });

  it("animates from a clock, not the music, when there is no signal", async () => {
    const { engine } = await playingEngine("synthetic");
    render(<TapeEq engine={engine} running />);
    runFrame(0);
    const first = heights();
    runFrame(400);
    expect(heights()).not.toEqual(first);
    expect(first[0]).toBe(`${Math.round(clockLevel(0, 0) * 100)}%`);
  });

  it("draws the hiss analyser in synthetic mode when the hiss is on", async () => {
    const { engine, h } = await playingEngine("synthetic");
    engine.setHiss(true);
    h.ctx.nodesOf("analyser")[1].spectrum = 51;
    render(<TapeEq engine={engine} running />);
    runFrame();
    expect(new Set(heights())).toEqual(new Set(["20%"]));
  });

  describe("reduced motion", () => {
    it("shows a static meter and never starts a frame loop", async () => {
      stubReducedMotion(true);
      const { engine } = await playingEngine();
      render(<TapeEq engine={engine} running />);

      expect(requestFrame).not.toHaveBeenCalled();
      expect(screen.getByTestId("eq")).toHaveAttribute("data-static", "true");
      expect(heights()).toEqual(EQ_STATIC_LEVELS.map((level) => `${Math.round(level * 100)}%`));
    });

    it("stops a running loop when the preference turns on, and restarts it when it turns off", async () => {
      const motion = stubReducedMotion(false);
      const { engine } = await playingEngine();
      render(<TapeEq engine={engine} running />);
      expect(frames.size).toBe(1);

      motion.set(true);
      expect(frames.size).toBe(0);
      expect(screen.getByTestId("eq")).toHaveAttribute("data-static", "true");

      motion.set(false);
      expect(frames.size).toBe(1);
      expect(screen.getByTestId("eq")).toHaveAttribute("data-static", "false");
    });
  });
});

describe("barLevel and clockLevel", () => {
  it("averages the bins of a bar and scales to 0..1", () => {
    const bins = new Uint8Array(24).fill(0);
    bins.fill(255, 0, 2);
    expect(barLevel(bins, 0)).toBe(1);
    expect(barLevel(bins, 1)).toBe(0);
  });

  it("covers every bin and handles fewer bins than bars", () => {
    expect(barLevel(new Uint8Array([255, 0]), 0)).toBe(1);
    expect(barLevel(new Uint8Array([255, 0]), EQ_BAR_COUNT - 1)).toBe(0);
  });

  it("keeps the clock levels in range", () => {
    for (let time = 0; time < 5000; time += 137) {
      for (let index = 0; index < EQ_BAR_COUNT; index += 1) {
        const level = clockLevel(time, index);
        expect(level).toBeGreaterThan(0);
        expect(level).toBeLessThanOrEqual(1);
      }
    }
  });
});
