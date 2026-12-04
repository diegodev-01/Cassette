import { describe, expect, it } from "vitest";
import { UNAVAILABLE_PLAYBACK } from "../domain/trackMeta";
import { flush, makeHarness, type PlayerHarness } from "../test/fakeAudio";
import { makeTrack } from "../test/fixtures";
import type { Track } from "../types/track";
import { renderClick } from "./effects";
import { PlayerEngine } from "./engine";

const track = (n: number, overrides: Partial<Track> = {}): Track =>
  makeTrack({
    track_id: `dz_${n}`,
    title: `Song ${n}`,
    duration_sec: 200,
    playback: { type: "stream", url: `https://old.test/${n}.mp3` },
    ...overrides,
  });

const A = [track(1), track(2), track(3)];
const B = [track(11), track(12)];

function setup(sideA = A, sideB = B): { engine: PlayerEngine; h: PlayerHarness } {
  const h = makeHarness([...sideA, ...sideB]);
  const engine = new PlayerEngine(h.deps);
  engine.setSides(sideA, sideB);
  return { engine, h };
}

/** Lets the pending load of the current track finish. */
async function loaded(h: PlayerHarness, duration = 200) {
  await flush();
  h.cors.canPlay(duration);
}

const noticeTexts = (engine: PlayerEngine) => engine.getState().notices.map((n) => n.text);

function clicks(h: PlayerHarness): number[] {
  return h.ctx
    .nodesOf("buffer-source")
    .filter((node) => !node.loop && node.started > 0)
    .map((node) => (node.buffer as unknown as { length: number }).length);
}

describe("PlayerEngine: sides", () => {
  it("starts on Side A and knows whether there is a Side B", () => {
    expect(setup().engine.getState()).toMatchObject({ side: "A", hasSideB: true });
    expect(setup(A, []).engine.getState()).toMatchObject({ side: "A", hasSideB: false });
  });

  it("plays only the tracks of the side on the deck", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);
    h.cors.finish();
    await flush();
    expect(engine.getState()).toMatchObject({ queueLength: 3, trackIndex: 1 });
  });
});

describe("PlayerEngine: flip", () => {
  it("does nothing without a Side B", async () => {
    const { engine, h } = setup(A, []);
    engine.play();
    await loaded(h);
    const before = engine.getState();

    engine.flip();

    expect(engine.getState()).toBe(before);
    expect(h.cors.paused).toBe(false);
  });

  it("switches to Side B at its start the first time, and keeps playing", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);

    engine.flip();
    expect(engine.getState()).toMatchObject({ side: "B", trackIndex: 0, status: "loading", queueLength: 2 });

    await flush();
    expect(h.cors.src).toBe("https://cdn.test/dz_11/fresh.mp3");
    h.cors.canPlay();
    expect(engine.getState()).toMatchObject({ side: "B", status: "playing", currentTime: 0 });
  });

  it("pauses the music and plays a flip click before the other side starts", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);
    const flipLength = renderClick("flip", h.ctx.sampleRate).length;

    engine.flip();

    expect(h.cors.src).toBe("");
    expect(h.cors.paused).toBe(true);
    expect(clicks(h).at(-1)).toBe(flipLength);
    // The flip click replaces the stop click.
    expect(clicks(h)).toEqual([renderClick("play", h.ctx.sampleRate).length, flipLength]);
  });

  it("restores the position of each side: track and time", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);
    h.cors.finish();
    await flush();
    h.cors.canPlay();
    h.cors.tick(42);
    expect(engine.getState()).toMatchObject({ side: "A", trackIndex: 1 });

    engine.flip();
    await flush();
    h.cors.canPlay();
    h.cors.finish();
    await flush();
    h.cors.canPlay();
    h.cors.tick(15);
    expect(engine.getState()).toMatchObject({ side: "B", trackIndex: 1 });

    engine.flip();
    expect(engine.getState()).toMatchObject({ side: "A", trackIndex: 1, status: "loading" });
    await flush();
    expect(h.cors.src).toBe("https://cdn.test/dz_2/fresh.mp3");
    h.cors.currentTime = 0;
    h.cors.canPlay();
    expect(h.cors.currentTime).toBe(42);
    expect(engine.getState()).toMatchObject({ side: "A", status: "playing", currentTime: 42 });

    engine.flip();
    await flush();
    expect(h.cors.src).toBe("https://cdn.test/dz_12/fresh.mp3");
    h.cors.currentTime = 0;
    h.cors.canPlay();
    expect(h.cors.currentTime).toBe(15);
    expect(engine.getState()).toMatchObject({ side: "B", trackIndex: 1, currentTime: 15 });
  });

  it("saves the live position, not the last time update", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);
    h.cors.currentTime = 77.5;

    engine.flip();
    await flush();
    h.cors.canPlay();
    engine.flip();
    await flush();
    h.cors.canPlay();

    expect(h.cors.currentTime).toBe(77.5);
  });

  it("leaves a stopped deck stopped, with each side's place shown", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);
    h.cors.tick(30);
    engine.pause();

    engine.flip();
    expect(engine.getState()).toMatchObject({ side: "B", status: "idle", trackIndex: 0, currentTime: 0 });
    expect(h.resolve).toHaveBeenCalledTimes(1);

    engine.flip();
    expect(engine.getState()).toMatchObject({ side: "A", status: "idle", trackIndex: 0, currentTime: 30 });

    engine.play();
    await flush();
    h.cors.currentTime = 0;
    h.cors.canPlay();
    expect(h.cors.currentTime).toBe(30);
    expect(engine.getState()).toMatchObject({ status: "playing", currentTime: 30 });
  });

  it("plays Side B from its start when Play follows the first flip of a tape that never played", async () => {
    const { engine, h } = setup();
    engine.flip();
    expect(engine.getState()).toMatchObject({ side: "B", status: "idle" });
    engine.play();
    await flush();
    expect(h.cors.src).toBe("https://cdn.test/dz_11/fresh.mp3");
  });

  it("stops any scrub", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);
    engine.startScrub("forward");
    engine.flip();
    expect(engine.getState().scrubbing).toBeNull();
  });

  it("clears the notices of the side it leaves", async () => {
    const { engine } = setup([track(1, { playback: UNAVAILABLE_PLAYBACK }), track(2)], B);
    engine.play();
    await flush();
    expect(noticeTexts(engine)).toHaveLength(1);
    engine.flip();
    expect(noticeTexts(engine)).toEqual([]);
  });

  it("skips an unavailable track at the saved place", async () => {
    const sideB = [track(11), track(12, { playback: UNAVAILABLE_PLAYBACK }), track(13)];
    const { engine, h } = setup(A, sideB);
    engine.play();
    await loaded(h);
    engine.flip();
    await flush();
    h.cors.canPlay();
    engine.next();
    await flush();
    expect(engine.getState()).toMatchObject({ side: "B", trackIndex: 2 });
    engine.flip();
    await flush();
    h.cors.canPlay();
    engine.flip();
    await flush();
    expect(engine.getState()).toMatchObject({ side: "B", trackIndex: 2 });
  });
});

describe("PlayerEngine: sides that change", () => {
  it("follows the saved place of the other side by track", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);
    h.cors.finish();
    await flush();
    h.cors.canPlay();
    h.cors.tick(20);
    engine.flip();
    await flush();
    h.cors.canPlay();

    // Side A gets a track in front while the tape is on Side B.
    engine.setSides([track(9), ...A], B);
    engine.flip();
    expect(engine.getState()).toMatchObject({ side: "A", trackIndex: 2 });
    await flush();
    expect(h.cors.src).toBe("https://cdn.test/dz_2/fresh.mp3");
  });

  it("goes back to the start of a side whose saved track is gone", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);
    h.cors.finish();
    await flush();
    h.cors.canPlay();
    engine.flip();
    await flush();
    h.cors.canPlay();

    engine.setSides([track(5), track(6)], B);
    engine.flip();
    expect(engine.getState()).toMatchObject({ side: "A", trackIndex: 0, status: "loading" });
  });

  it("returns to Side A, where it was left, when Side B is cleared on the deck", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);
    h.cors.finish();
    await flush();
    h.cors.canPlay();
    h.cors.tick(8);
    engine.flip();
    await flush();
    h.cors.canPlay();

    engine.setSides(A, []);

    expect(engine.getState()).toMatchObject({ side: "A", status: "idle", trackIndex: 1, hasSideB: false, currentTime: 8 });
    expect(noticeTexts(engine)).toEqual(["Side B was cleared, so the tape is back on Side A."]);
    expect(h.cors.src).toBe("");
  });

  it("does not disturb the deck when Side B is cleared while Side A is on it", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);
    engine.setSides(A, []);
    expect(engine.getState()).toMatchObject({ side: "A", status: "playing", hasSideB: false });
  });

  it("reports the side progress at the live position", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h, 100);
    h.cors.currentTime = 25;
    expect(engine.getSideProgress()).toEqual({ elapsed: 25, total: 100 + 200 + 200 });
  });
});
