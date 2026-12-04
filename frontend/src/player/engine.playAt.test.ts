import { describe, expect, it } from "vitest";
import { UNAVAILABLE_PLAYBACK } from "../domain/trackMeta";
import {
  HARNESS_START_TIME,
  flush,
  makeHarness,
  resolvedAgo,
  type PlayerHarness,
} from "../test/fakeAudio";
import { makeTrack } from "../test/fixtures";
import type { Track } from "../types/track";
import { PLAYBACK_URL_MAX_AGE_MS, PlayerEngine } from "./engine";

const track = (n: number, overrides: Partial<Track> = {}): Track =>
  makeTrack({
    track_id: `dz_${n}`,
    title: `Song ${n}`,
    duration_sec: 200,
    playback: { type: "stream", url: `https://old.test/${n}.mp3` },
    ...overrides,
  });

const A = [track(1), track(2), track(3)];
const B = [track(11), track(12), track(13), track(14)];

function setup(sideA: Track[] = A, sideB: Track[] = B): { engine: PlayerEngine; h: PlayerHarness } {
  const h = makeHarness([...sideA, ...sideB]);
  const engine = new PlayerEngine(h.deps);
  engine.setSides(sideA, sideB);
  return { engine, h };
}

/** The track as the API stamps it: resolved `ageMs` before the harness clock. */
const stamped = (n: number, ageMs = 0) => resolvedAgo(track(n), HARNESS_START_TIME, ageMs);

const noticeTexts = (engine: PlayerEngine) => engine.getState().notices.map((n) => n.text);

async function loaded(h: PlayerHarness, duration = 200) {
  await flush();
  h.cors.canPlay(duration);
}

describe("PlayerEngine.playAt: the side and the index", () => {
  it("flips from Side A to Side B and starts at the right index", async () => {
    const { engine, h } = setup();

    engine.playAt("B", 2);
    await loaded(h);

    expect(engine.getState()).toMatchObject({
      side: "B",
      status: "playing",
      trackIndex: 2,
      queueLength: 4,
    });
    expect(engine.getState().track?.track_id).toBe("dz_13");
    expect(h.cors.src).toContain("dz_13");
  });

  it("keeps the place Side A was left at, for the next flip", async () => {
    const { engine, h } = setup();
    engine.play();
    await loaded(h);
    engine.next();
    await loaded(h);
    h.cors.tick(30);

    engine.playAt("B", 1);
    await loaded(h);
    engine.flip();
    await loaded(h);

    expect(engine.getState()).toMatchObject({ side: "A", trackIndex: 1, status: "playing" });
    expect(engine.getState().currentTime).toBe(30);
  });

  it("plays a different row of the side on the deck from its start", async () => {
    const { engine, h } = setup();
    engine.playAt("B", 0);
    await loaded(h);
    h.cors.tick(45);

    engine.playAt("B", 3);
    await loaded(h);

    expect(engine.getState()).toMatchObject({ side: "B", trackIndex: 3, status: "playing", currentTime: 0 });
    expect(engine.getState().track?.track_id).toBe("dz_14");
  });

  it("goes back to Side A when asked to play a Side A row from Side B", async () => {
    const { engine, h } = setup();
    engine.playAt("B", 1);
    await loaded(h);

    engine.playAt("A", 2);
    await loaded(h);

    expect(engine.getState()).toMatchObject({ side: "A", trackIndex: 2, status: "playing" });
  });

  it("starts a stopped deck on Side B when the tape was never played", async () => {
    const { engine, h } = setup();
    expect(engine.getState().status).toBe("idle");

    engine.playAt("B", 0);
    await loaded(h);

    expect(engine.getState()).toMatchObject({ side: "B", trackIndex: 0, status: "playing" });
  });

  it("does nothing for an index that does not exist or a side with no tracks", () => {
    const { engine, h } = setup(A, []);
    engine.playAt("B", 0);
    engine.playAt("A", 7);
    engine.playAt("A", -1);
    expect(engine.getState()).toMatchObject({ side: "A", status: "idle" });
    expect(h.createAudio).not.toHaveBeenCalled();
  });

  it("does nothing for a track that cannot play, and does not flip", () => {
    const { engine, h } = setup(A, [track(11, { playback: UNAVAILABLE_PLAYBACK }), track(12)]);
    engine.playAt("B", 0);
    expect(engine.getState()).toMatchObject({ side: "A", status: "idle" });
    expect(h.createAudio).not.toHaveBeenCalled();
  });

  it("does nothing for the track that is already playing", async () => {
    const { engine, h } = setup();
    engine.playAt("B", 1);
    await loaded(h);
    h.cors.tick(20);
    const plays = h.cors.playCalls;

    engine.playAt("B", 1);

    expect(h.cors.playCalls).toBe(plays);
    expect(engine.getState().currentTime).toBe(20);
  });

  it("resumes the paused track where it stopped", async () => {
    const { engine, h } = setup();
    engine.playAt("B", 1);
    await loaded(h);
    h.cors.tick(20);
    engine.pause();
    const plays = h.cors.playCalls;

    engine.playAt("B", 1);

    expect(h.cors.playCalls).toBe(plays + 1);
    expect(engine.getState()).toMatchObject({ status: "playing", trackIndex: 1 });
    expect(h.cors.currentTime).toBe(20);
  });

  it("clears the notices of the run before it starts", async () => {
    const { engine, h } = setup(A, [track(11), track(12, { playback: UNAVAILABLE_PLAYBACK }), track(13)]);
    engine.playAt("B", 0);
    await loaded(h);
    engine.next();
    await loaded(h);
    expect(noticeTexts(engine)).toEqual(["Skipped “Song 12”: it's unavailable."]);

    engine.playAt("B", 0);
    await loaded(h);

    expect(noticeTexts(engine)).toEqual([]);
  });
});

describe("PlayerEngine.playAt: inside the click", () => {
  it("calls audio.play() synchronously when the URL was resolved less than 10 minutes ago", () => {
    const fresh = [stamped(11), stamped(12, PLAYBACK_URL_MAX_AGE_MS - 1)];
    const { engine, h } = setup(A, fresh);

    engine.playAt("B", 1);

    // No await: everything below happened inside the call.
    expect(h.cors.playCalls).toBe(1);
    expect(h.cors.src).toContain("dz_12/batch.mp3");
    expect(h.resolve).not.toHaveBeenCalled();
    expect(engine.getState()).toMatchObject({ side: "B", trackIndex: 1, status: "loading" });
  });

  it("resolves first when the URL is 10 minutes old or was never stamped", async () => {
    const old = [stamped(11, PLAYBACK_URL_MAX_AGE_MS), track(12)];
    const { engine, h } = setup(A, old);

    engine.playAt("B", 0);
    expect(h.cors).toBeUndefined();
    expect(h.resolve).toHaveBeenCalledWith(["dz_11"]);
    await flush();
    expect(h.cors.playCalls).toBe(1);
    expect(h.cors.src).toContain("dz_11/fresh.mp3");

    engine.playAt("B", 1);
    expect(h.resolve).toHaveBeenLastCalledWith(["dz_12"]);
    await flush();
    expect(h.cors.src).toContain("dz_12/fresh.mp3");
  });

  it("calls audio.play() synchronously for a track that was resolved by an earlier play", async () => {
    const { engine, h } = setup();
    engine.playAt("B", 0);
    await loaded(h);
    engine.playAt("B", 1);
    await loaded(h);
    h.resolve.mockClear();
    const plays = h.cors.playCalls;

    engine.playAt("B", 0);

    expect(h.cors.playCalls).toBe(plays + 1);
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it("flips and plays in the same call when the URL is fresh, and the other side stays put", () => {
    const { engine, h } = setup(A, [stamped(11), stamped(12)]);

    engine.playAt("B", 0);

    expect(engine.getState().side).toBe("B");
    expect(h.cors.playCalls).toBe(1);
  });
});

describe("PlayerEngine.playAt: errors", () => {
  it("re-resolves once after a load error on a fresh URL, then plays", async () => {
    const { engine, h } = setup(A, [stamped(11), stamped(12)]);
    engine.playAt("B", 0);
    h.cors.fail();
    h.plain.fail();
    await flush();

    expect(h.resolve).toHaveBeenCalledTimes(1);
    expect(h.resolve).toHaveBeenCalledWith(["dz_11"]);
    expect(h.plain.src).toContain("dz_11/fresh.mp3");
    h.plain.canPlay();
    expect(engine.getState()).toMatchObject({ status: "playing", trackIndex: 0 });
    expect(noticeTexts(engine)).toEqual([]);
  });

  it("skips the track with a notice when the re-resolved URL fails too", async () => {
    const { engine, h } = setup(A, [stamped(11), stamped(12)]);
    engine.playAt("B", 0);
    h.cors.fail();
    h.plain.fail();
    await flush();
    h.plain.fail();
    await flush();

    expect(h.resolve).toHaveBeenCalledTimes(1);
    expect(noticeTexts(engine)).toEqual(["Skipped “Song 11”: it couldn't be loaded."]);
    expect(engine.getState()).toMatchObject({ side: "B", trackIndex: 1 });
  });

  it("marks a skipped track as unavailable until it loads", async () => {
    const { engine, h } = setup(A, [track(11), track(12)]);
    engine.playAt("B", 0);
    await flush();
    h.cors.fail();
    h.plain.fail();
    await flush();
    expect(engine.getState().unavailableIds).toEqual(["dz_11"]);

    h.cors.canPlay();
    expect(engine.getState().trackIndex).toBe(1);
    expect(engine.getState().unavailableIds).toEqual(["dz_11"]);

    engine.playAt("B", 0);
    await flush();
    h.cors.canPlay();
    expect(engine.getState()).toMatchObject({ trackIndex: 0, status: "playing" });
    expect(engine.getState().unavailableIds).toEqual([]);
  });
});
