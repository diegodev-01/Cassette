import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlayerEngine } from "../player/engine";
import { makeHarness } from "../test/fakeAudio";
import { makeDesign, makeTrack } from "../test/fixtures";
import { FLIP_DURATION_MS, FLIP_MIDPOINT_MS } from "./cassette/flip";
import { TapePreview } from "./TapePreview";

const track = (n: number) =>
  makeTrack({
    track_id: `dz_${n}`,
    title: `Song ${n}`,
    duration_sec: 100,
    playback: { type: "stream", url: `https://old.test/${n}.mp3` },
  });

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

let engine: PlayerEngine;
let click: ReturnType<typeof vi.spyOn>;

function setup() {
  const tracks = [track(1), track(2)];
  engine = new PlayerEngine(makeHarness(tracks).deps);
  engine.setSides(tracks, [track(11)]);
  click = vi.spyOn(engine, "playClick");
  return render(<TapePreview design={makeDesign({ shell: "neon" })} engine={engine} />);
}

const card = () => screen.getByTestId("cassette-card");
const flipRoot = (container: HTMLElement) => container.querySelector<HTMLElement>(".cassette-flip")!;
const faces = (container: HTMLElement) => container.querySelectorAll(".cassette-face");
const markers = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("[data-part='side-marker']")).map((marker) => marker.textContent);
const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  stubReducedMotion(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("cassette flip animation", () => {
  it("rests on the side of the deck: one face, no turn", () => {
    const { container } = setup();
    expect(card()).toHaveAttribute("data-flip", "idle");
    expect(flipRoot(container)).toHaveAttribute("data-side", "A");
    expect(faces(container)).toHaveLength(1);
    expect(markers(container)).toEqual(["A"]);
  });

  it("starts the turn when the deck flips: a back face with the other side appears", () => {
    const { container } = setup();
    act(() => engine.flip());

    expect(card()).toHaveAttribute("data-flip", "running");
    expect(faces(container)).toHaveLength(2);
    expect(container.querySelector(".cassette-face-back")).not.toBeNull();
    expect(markers(container)).toEqual(["A", "B"]);
    // Still showing the old side: the swap is at the midpoint.
    expect(flipRoot(container)).toHaveAttribute("data-side", "A");
  });

  it("never delays the deck: the engine is on the new side at once, before the turn has run", () => {
    setup();
    act(() => engine.flip());
    expect(engine.getState().side).toBe("B");
    advance(1);
    expect(engine.getState().side).toBe("B");
  });

  it("swaps the side and clicks at the midpoint, and not before", () => {
    const { container } = setup();
    act(() => engine.flip());
    click.mockClear();

    advance(FLIP_MIDPOINT_MS - 1);
    expect(flipRoot(container)).toHaveAttribute("data-side", "A");
    expect(click).not.toHaveBeenCalled();

    advance(1);
    expect(flipRoot(container)).toHaveAttribute("data-side", "B");
    expect(click).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledWith("flip");
  });

  it("ends on the new side after about 650 ms, with one face again", () => {
    const { container } = setup();
    act(() => engine.flip());

    advance(FLIP_DURATION_MS - 1);
    expect(card()).toHaveAttribute("data-flip", "running");
    advance(1);

    expect(card()).toHaveAttribute("data-flip", "idle");
    expect(faces(container)).toHaveLength(1);
    expect(markers(container)).toEqual(["B"]);
    expect(flipRoot(container)).toHaveAttribute("data-side", "B");
  });

  it("leaves no timer behind once the turn is over", () => {
    setup();
    act(() => engine.flip());
    advance(FLIP_DURATION_MS);
    expect(vi.getTimerCount()).toBe(0);
  });

  describe("rapid repeated flips", () => {
    it("queues a flip back and runs it after the first turn, ending on the last requested side", () => {
      const { container } = setup();
      act(() => engine.flip());
      advance(100);
      act(() => engine.flip());
      expect(engine.getState().side).toBe("A");

      // The first turn is not cut short.
      advance(FLIP_DURATION_MS - 100);
      expect(card()).toHaveAttribute("data-flip", "running");
      expect(markers(container)).toEqual(["B", "A"]);

      advance(FLIP_DURATION_MS);
      expect(card()).toHaveAttribute("data-flip", "idle");
      expect(markers(container)).toEqual(["A"]);
      // One click at the midpoint of each of the two turns (the engine clicks through its own sound path).
      expect(click).toHaveBeenCalledTimes(2);
    });

    it("needs no second turn when the flips cancel out", () => {
      const { container } = setup();
      act(() => engine.flip());
      advance(100);
      act(() => engine.flip());
      advance(100);
      act(() => engine.flip());
      expect(engine.getState().side).toBe("B");

      advance(FLIP_DURATION_MS);
      expect(card()).toHaveAttribute("data-flip", "idle");
      expect(markers(container)).toEqual(["B"]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("survives a burst of flips and ends on the side of the deck", () => {
      const { container } = setup();
      for (let i = 0; i < 11; i += 1) {
        act(() => engine.flip());
        advance(30);
      }
      expect(engine.getState().side).toBe("B");
      advance(FLIP_DURATION_MS * 3);
      expect(card()).toHaveAttribute("data-flip", "idle");
      expect(markers(container)).toEqual([engine.getState().side]);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("with reduced motion", () => {
    beforeEach(() => {
      stubReducedMotion(true);
    });

    it("swaps at once: no turn, one face, no timer, and no click of its own", () => {
      const { container } = setup();
      click.mockClear();
      act(() => engine.flip());

      expect(card()).toHaveAttribute("data-flip", "idle");
      expect(faces(container)).toHaveLength(1);
      expect(markers(container)).toEqual(["B"]);
      expect(flipRoot(container)).toHaveAttribute("data-side", "B");
      expect(vi.getTimerCount()).toBe(0);
      expect(click).not.toHaveBeenCalled();
    });

    it("snaps a turn in progress when the preference changes", () => {
      const motion = stubReducedMotion(false);
      const { container } = setup();
      act(() => engine.flip());
      expect(card()).toHaveAttribute("data-flip", "running");

      motion.set(true);
      expect(card()).toHaveAttribute("data-flip", "idle");
      expect(markers(container)).toEqual(["B"]);
      advance(FLIP_DURATION_MS);
      expect(markers(container)).toEqual(["B"]);
    });
  });
});

describe("cassette without a player", () => {
  it("has no side marker and no turn", () => {
    const { container } = render(<TapePreview design={makeDesign()} />);
    expect(container.querySelector("[data-part='side-marker']")).toBeNull();
    expect(card()).toHaveAttribute("data-flip", "idle");
    expect(vi.getTimerCount()).toBe(0);
  });
});
