import { describe, expect, it } from "vitest";
import { flush, makeHarness, type PlayerHarness } from "../test/fakeAudio";
import { makeTrack } from "../test/fixtures";
import type { Track } from "../types/track";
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
const B = [track(11), track(12), track(13)];
const NEW_B = [track(21), track(22)];

function setup(sideA = A, sideB = B): { engine: PlayerEngine; h: PlayerHarness } {
  const h = makeHarness([...sideA, ...sideB, ...NEW_B]);
  const engine = new PlayerEngine(h.deps);
  engine.setSides(sideA, sideB);
  return { engine, h };
}

async function loaded(h: PlayerHarness, duration = 200) {
  await flush();
  h.cors.canPlay(duration);
}

const noticeTexts = (engine: PlayerEngine) => engine.getState().notices.map((n) => n.text);

describe("PlayerEngine.resetSideB", () => {
  it("stops Side B, goes back to track 0 and says so when Side B is on the deck", async () => {
    const { engine, h } = setup();
    engine.flip();
    engine.play();
    await loaded(h);
    engine.next();
    await loaded(h);
    expect(engine.getState()).toMatchObject({ side: "B", status: "playing", trackIndex: 1 });

    engine.resetSideB();
    engine.setSides(A, NEW_B);

    expect(engine.getState()).toMatchObject({
      side: "B",
      status: "idle",
      trackIndex: 0,
      currentTime: 0,
      queueLength: 2,
    });
    expect(noticeTexts(engine)).toEqual(["Side B was regenerated."]);
    expect(h.cors.src).toBe("");
  });

  it("also resets a Side B that is on the deck but not playing", () => {
    const { engine } = setup();
    engine.flip();
    engine.next();
    expect(engine.getState().trackIndex).toBe(1);

    engine.resetSideB();

    expect(engine.getState()).toMatchObject({ side: "B", status: "idle", trackIndex: 0 });
    expect(noticeTexts(engine)).toEqual(["Side B was regenerated."]);
  });

  it("leaves Side A playing, with no notice, when Side A is on the deck", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);
    h.cors.tick(42);

    engine.resetSideB();
    engine.setSides(A, NEW_B);

    expect(engine.getState()).toMatchObject({ side: "A", status: "playing", trackIndex: 0 });
    expect(h.cors.paused).toBe(false);
    expect(noticeTexts(engine)).toEqual([]);
  });

  it("forgets where Side B was left, so the next flip starts it from track 0", async () => {
    const { engine, h } = setup();
    engine.flip();
    engine.next();
    engine.flip();
    expect(engine.getState().side).toBe("A");

    engine.resetSideB();
    engine.setSides(A, NEW_B);
    engine.flip();

    expect(engine.getState()).toMatchObject({ side: "B", trackIndex: 0, status: "idle" });
    engine.play();
    await flush();
    expect(h.cors.src).toContain("dz_21");
  });

  it("keeps Side A's saved position through a reset on Side B", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);
    engine.next();
    await loaded(h);
    h.cors.tick(30);
    engine.flip();
    expect(engine.getState()).toMatchObject({ side: "B", trackIndex: 0 });

    engine.resetSideB();
    engine.setSides(A, [NEW_B[0]]);
    engine.flip();

    expect(engine.getState()).toMatchObject({ side: "A", trackIndex: 1 });
    expect(engine.getCurrentTime()).toBe(30);
  });
});
