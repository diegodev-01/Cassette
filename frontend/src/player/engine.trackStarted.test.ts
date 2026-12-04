import { describe, expect, it, vi } from "vitest";
import { FakeAudio, flush, makeHarness, type PlayerHarness } from "../test/fakeAudio";
import { makeTrack } from "../test/fixtures";
import type { Track } from "../types/track";
import { PlayerEngine } from "./engine";
import type { TrackStartedInfo } from "./types";

const track = (n: number, overrides: Partial<Track> = {}): Track =>
  makeTrack({
    track_id: `dz_${n}`,
    title: `Song ${n}`,
    duration_sec: 200,
    playback: { type: "stream", url: `https://old.test/${n}.mp3` },
    ...overrides,
  });

const A = [track(1), track(2), track(3)];
const B = [track(11), track(12, { playback: { type: "preview", url: "https://old.test/12.mp3" } })];

function setup(sideA = A, sideB = B) {
  const h = makeHarness([...sideA, ...sideB]);
  const started: TrackStartedInfo[] = [];
  const engine = new PlayerEngine({ ...h.deps, onTrackStarted: (info) => started.push(info) });
  engine.setSides(sideA, sideB);
  return { engine, h, started };
}

async function loaded(h: PlayerHarness, duration = 200) {
  await flush();
  h.cors.canPlay(duration);
}

const ids = (started: readonly TrackStartedInfo[]) => started.map((info) => info.track_id);

describe("PlayerEngine: onTrackStarted", () => {
  it("fires once when Play starts a track, after it can play and not before", async () => {
    const { engine, h, started } = setup();
    engine.play();
    await flush();
    expect(started).toEqual([]);

    h.cors.canPlay();
    expect(started).toEqual([{ track_id: "dz_1", side: "A", index: 0, isPreview: false }]);
  });

  it("fires for a row Play, with the side and index of that row", async () => {
    const { engine, h, started } = setup();
    engine.playAt("A", 2);
    await loaded(h);
    expect(started).toEqual([{ track_id: "dz_3", side: "A", index: 2, isPreview: false }]);
  });

  it("fires for a Side B row, and says when it is only a preview", async () => {
    const { engine, h, started } = setup();
    engine.playAt("B", 1);
    await loaded(h);
    expect(started).toEqual([{ track_id: "dz_12", side: "B", index: 1, isPreview: true }]);
  });

  it("fires for the next track when one ends", async () => {
    const { engine, h, started } = setup();
    engine.play();
    await loaded(h);
    h.cors.finish();
    await loaded(h);
    expect(ids(started)).toEqual(["dz_1", "dz_2"]);
  });

  it("fires for next and previous while playing", async () => {
    const { engine, h, started } = setup();
    engine.play();
    await loaded(h);
    engine.next();
    await loaded(h);
    engine.previous();
    await loaded(h);
    expect(ids(started)).toEqual(["dz_1", "dz_2", "dz_1"]);
  });

  it("fires for Play on the other side after a flip", async () => {
    const { engine, h, started } = setup();
    engine.flip();
    engine.play();
    await loaded(h);
    expect(started).toEqual([{ track_id: "dz_11", side: "B", index: 0, isPreview: false }]);
  });

  it("does not fire when next only moves the cursor of a stopped deck, but does when Play follows", async () => {
    const { engine, h, started } = setup();
    engine.next();
    expect(started).toEqual([]);
    engine.play();
    await loaded(h);
    expect(ids(started)).toEqual(["dz_2"]);
  });

  it("does not fire again when Play resumes after a pause", async () => {
    const { engine, h, started } = setup();
    engine.play();
    await loaded(h);
    engine.pause();
    engine.play();
    await flush();
    engine.pause();
    engine.play();
    await flush();

    expect(engine.getState().status).toBe("playing");
    expect(ids(started)).toEqual(["dz_1"]);
  });

  it("fires once for a track paused while it was still loading", async () => {
    const { engine, h, started } = setup();
    engine.play();
    await flush();
    engine.pause();
    engine.play();
    h.cors.canPlay();
    expect(ids(started)).toEqual(["dz_1"]);
  });

  it("does not fire again when recover() loads the track a second time", async () => {
    const { engine, h, started } = setup();
    engine.play();
    await loaded(h);
    expect(ids(started)).toEqual(["dz_1"]);

    h.cors.fail();
    await flush();
    h.cors.canPlay();

    expect(engine.getState().status).toBe("playing");
    expect(h.resolve).toHaveBeenCalledTimes(2);
    expect(ids(started)).toEqual(["dz_1"]);
  });

  it("does not fire for a track that cannot be loaded, only for the one that plays instead", async () => {
    const h = makeHarness([A[1]]);
    const started: TrackStartedInfo[] = [];
    const engine = new PlayerEngine({ ...h.deps, onTrackStarted: (info) => started.push(info) });
    // Song 1 is unknown to the resolver, so it is skipped.
    engine.setSides([A[0], A[1]], []);
    engine.play();
    await loaded(h);
    expect(ids(started)).toEqual(["dz_2"]);
  });

  it("does not fire when the load fails after both elements are tried", async () => {
    const h = makeHarness([...A]);
    const started: TrackStartedInfo[] = [];
    const engine = new PlayerEngine({ ...h.deps, onTrackStarted: (info) => started.push(info) });
    engine.setSides([A[0]], []);
    engine.play();
    await flush();
    h.cors.fail();
    h.plain.fail();
    await flush();
    expect(started).toEqual([]);
  });

  it("fires when Play is pressed after the browser blocked the start, not at the blocked load", async () => {
    const { engine, h, started } = setup();
    const blocked = Object.assign(new Error("blocked"), { name: "NotAllowedError" });
    const original = FakeAudio.prototype.play;
    let block = true;
    const spy = vi.spyOn(FakeAudio.prototype, "play").mockImplementation(function (this: FakeAudio) {
      this.playError = block ? blocked : null;
      return original.call(this);
    });

    try {
      engine.play();
      await flush();
      h.cors.canPlay();
      expect(engine.getState().status).toBe("paused");
      expect(started).toEqual([]);

      block = false;
      engine.play();
      await flush();
      expect(engine.getState().status).toBe("playing");
      expect(ids(started)).toEqual(["dz_1"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps playing when the listener throws", async () => {
    const h = makeHarness(A);
    const engine = new PlayerEngine({
      ...h.deps,
      onTrackStarted: () => {
        throw new Error("listener broke");
      },
    });
    engine.setSides(A, []);
    engine.play();
    await loaded(h);
    expect(engine.getState().status).toBe("playing");
  });

  it("works without a listener", async () => {
    const h = makeHarness(A);
    const engine = new PlayerEngine(h.deps);
    engine.setSides(A, []);
    engine.play();
    await loaded(h);
    expect(engine.getState().status).toBe("playing");
  });
});
