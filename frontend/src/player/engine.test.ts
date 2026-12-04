import { afterEach, describe, expect, it, vi } from "vitest";
import { UNAVAILABLE_PLAYBACK } from "../domain/trackMeta";
import { FakeAudio, fresh, flush, makeHarness, type PlayerHarness } from "../test/fakeAudio";
import { makeTrack } from "../test/fixtures";
import type { Track } from "../types/track";
import { PlayerEngine, SCRUB_INTERVAL_MS, SCRUB_STEP_SEC } from "./engine";

const track = (n: number, overrides: Partial<Track> = {}) =>
  makeTrack({
    track_id: `dz_${n}`,
    title: `Song ${n}`,
    duration_sec: 200,
    playback: { type: "stream", url: `https://old.test/${n}.mp3` },
    ...overrides,
  });

const unavailable = (n: number) => track(n, { playback: UNAVAILABLE_PLAYBACK });

function setup(tracks: Track[]): { engine: PlayerEngine; h: PlayerHarness } {
  const h = makeHarness(tracks);
  const engine = new PlayerEngine(h.deps);
  engine.setSides(tracks);
  return { engine, h };
}

/** Presses Play and lets the CORS element load the first track. */
async function playAndLoad(engine: PlayerEngine, h: PlayerHarness, duration = 200) {
  engine.play();
  await flush();
  h.cors.canPlay(duration);
}

const noticeTexts = (engine: PlayerEngine) => engine.getState().notices.map((n) => n.text);

afterEach(() => {
  vi.useRealTimers();
});

describe("PlayerEngine: queue", () => {
  it("starts idle on the first track of the queue", () => {
    const { engine } = setup([track(1), track(2)]);
    const state = engine.getState();
    expect(state).toMatchObject({ status: "idle", trackIndex: 0, queueLength: 2 });
    expect(state.track?.track_id).toBe("dz_1");
  });

  it("skips an unavailable track with a notice when advancing", async () => {
    const { engine, h } = setup([track(1), unavailable(2), track(3)]);
    await playAndLoad(engine, h);

    h.cors.finish();
    await flush();

    expect(engine.getState().trackIndex).toBe(2);
    expect(noticeTexts(engine)).toEqual(["Skipped “Song 2”: it's unavailable."]);
    expect(h.resolve).toHaveBeenLastCalledWith(["dz_3"]);
  });

  it("skips unavailable tracks at the start of the side", async () => {
    const { engine } = setup([unavailable(1), track(2)]);
    engine.play();
    await flush();

    expect(engine.getState().trackIndex).toBe(1);
    expect(noticeTexts(engine)).toEqual(["Skipped “Song 1”: it's unavailable."]);
  });

  it("ends the side with a notice for each track when none can play", async () => {
    const { engine } = setup([unavailable(1), unavailable(2)]);
    engine.play();
    await flush();

    expect(engine.getState().status).toBe("idle");
    expect(noticeTexts(engine)).toHaveLength(2);
  });

  it("skips unavailable tracks with Next and Previous", async () => {
    const { engine, h } = setup([track(1), unavailable(2), track(3)]);
    await playAndLoad(engine, h);

    engine.next();
    await flush();
    expect(engine.getState().trackIndex).toBe(2);

    engine.previous();
    await flush();
    expect(engine.getState().trackIndex).toBe(0);
  });

  it("reports whether Previous and Next can move", () => {
    const { engine } = setup([track(1), unavailable(2)]);
    expect(engine.getState()).toMatchObject({ canPrevious: false, canNext: false });
    engine.setSides([track(1), track(2)]);
    expect(engine.getState()).toMatchObject({ canPrevious: false, canNext: true });
  });

  it("moves the cursor without playing when stopped", async () => {
    const { engine, h } = setup([track(1), track(2)]);
    engine.next();
    await flush();
    expect(engine.getState()).toMatchObject({ status: "idle", trackIndex: 1 });
    expect(h.resolve).not.toHaveBeenCalled();
    expect(h.createAudio).not.toHaveBeenCalled();
  });

  it("follows the current track by id when the queue changes", async () => {
    const { engine, h } = setup([track(1), track(2)]);
    await playAndLoad(engine, h);
    engine.setSides([track(9), track(1), track(2)]);
    expect(engine.getState()).toMatchObject({ status: "playing", trackIndex: 1 });
  });

  it("stops with a notice when the playing track leaves the queue", async () => {
    const { engine, h } = setup([track(1), track(2)]);
    await playAndLoad(engine, h);
    engine.setSides([track(2)]);
    expect(engine.getState().status).toBe("idle");
    expect(noticeTexts(engine)).toEqual(["The track that was playing is no longer on this side."]);
    expect(h.cors.paused).toBe(true);
  });
});

describe("PlayerEngine: resolving at play", () => {
  it("resolves the current track only when Play starts it, and plays the fresh URL", async () => {
    const { engine, h } = setup([track(1)]);
    expect(h.resolve).not.toHaveBeenCalled();

    engine.play();
    await flush();

    expect(h.resolve).toHaveBeenCalledTimes(1);
    expect(h.resolve).toHaveBeenCalledWith(["dz_1"]);
    expect(h.cors.src).toBe("https://cdn.test/dz_1/fresh.mp3");
    expect(engine.getState().status).toBe("loading");
  });

  it.each([
    ["the request fails", () => Promise.reject(new Error("down"))],
    ["the track is not returned", () => Promise.resolve([] as Track[])],
    [
      "the result is not playable",
      () => Promise.resolve([track(1, { playback: { type: "external_only", url: null } })]),
    ],
    [
      "the result has no URL",
      () => Promise.resolve([track(1, { playback: { type: "stream", url: null } })]),
    ],
  ])("skips the track with a notice when %s", async (_name, answer) => {
    const { engine, h } = setup([track(1), track(2)]);
    h.resolve.mockImplementationOnce(answer).mockImplementation(async (ids) => [fresh(track(2))].filter((t) => ids.includes(t.track_id)));

    engine.play();
    await flush();

    expect(noticeTexts(engine)).toEqual(["Skipped “Song 1”: it couldn't be loaded."]);
    expect(engine.getState().trackIndex).toBe(1);
    expect(h.cors.src).toBe("https://cdn.test/dz_2/fresh.mp3");
  });

  it("ends the side when the last track cannot be resolved", async () => {
    const { engine, h } = setup([track(1)]);
    h.resolve.mockResolvedValue([]);
    engine.play();
    await flush();
    expect(engine.getState().status).toBe("idle");
    expect(noticeTexts(engine)).toHaveLength(1);
  });

  it("ignores an answer that arrives after Pause", async () => {
    const { engine, h } = setup([track(1)]);
    let answer!: (tracks: Track[]) => void;
    h.resolve.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));

    engine.play();
    engine.pause();
    answer([fresh(track(1))]);
    await flush();

    expect(engine.getState().status).toBe("paused");
    expect(h.audios).toHaveLength(0);

    engine.play();
    await flush();
    expect(h.cors.src).toBe("https://cdn.test/dz_1/fresh.mp3");
  });
});

describe("PlayerEngine: AudioContext", () => {
  it("creates and resumes the context only when Play is called", async () => {
    const h = makeHarness([track(1), track(2)]);
    const engine = new PlayerEngine(h.deps);
    engine.setSides([track(1), track(2)]);
    engine.next();
    engine.previous();
    engine.pause();
    engine.startScrub("forward");
    engine.stopScrub();
    engine.getState();
    await flush();

    expect(h.createAudioContext).not.toHaveBeenCalled();

    engine.play();

    expect(h.createAudioContext).toHaveBeenCalledTimes(1);
    expect(h.ctx.resumeCalls).toBe(1);
  });

  it("creates the context synchronously in play(), before any await", () => {
    const { engine, h } = setup([track(1)]);
    engine.play();
    expect(h.createAudioContext).toHaveBeenCalledTimes(1);
  });

  it("reuses one context and resumes it again on later Play calls", async () => {
    const { engine, h } = setup([track(1)]);
    await playAndLoad(engine, h);
    engine.pause();
    h.ctx.state = "suspended";
    engine.play();
    expect(h.createAudioContext).toHaveBeenCalledTimes(1);
    expect(h.ctx.resumeCalls).toBe(2);
  });

  it("plays directly, with no source node, when there is no AudioContext", async () => {
    const h = makeHarness([track(1)]);
    h.createAudioContext.mockImplementation(() => {
      throw new Error("not supported");
    });
    const engine = new PlayerEngine(h.deps);
    engine.setSides([track(1)]);

    engine.play();
    await flush();
    h.plain.canPlay();

    expect(h.plain.src).toBe("https://cdn.test/dz_1/fresh.mp3");
    expect(h.cors.src).toBe("");
    expect(engine.getState()).toMatchObject({ status: "playing", effectsMode: "synthetic" });
  });

  it("closes the context on dispose and can be used again", async () => {
    const { engine, h } = setup([track(1)]);
    await playAndLoad(engine, h);
    engine.dispose();
    expect(h.ctx.closeCalls).toBe(1);
    expect(engine.getState().status).toBe("idle");
    expect(h.cors.listenerCount()).toBe(0);

    engine.setSides([track(1)]);
    engine.play();
    await flush();
    expect(h.createAudioContext).toHaveBeenCalledTimes(2);
    expect(h.audios).toHaveLength(4);
  });
});

describe("PlayerEngine: CORS and the fallback", () => {
  it("loads with crossOrigin anonymous and connects the source node only after canplay", async () => {
    const { engine, h } = setup([track(1)]);
    engine.play();
    await flush();

    expect(h.cors.crossOrigin).toBe("anonymous");
    expect(h.cors.playCalls).toBe(1);
    expect(h.ctx.sources).toHaveLength(0);

    h.cors.canPlay();

    expect(h.ctx.sources).toHaveLength(1);
    expect(h.ctx.sources[0].element).toBe(h.cors);
    const [, musicGain] = h.ctx.nodesOf("gain");
    expect(h.ctx.sources[0].node.connections).toEqual([musicGain]);
    expect(engine.getState()).toMatchObject({ status: "playing", effectsMode: "cors" });
  });

  it("binds the CORS element to a source node once, across tracks", async () => {
    const { engine, h } = setup([track(1), track(2)]);
    await playAndLoad(engine, h);

    h.cors.finish();
    await flush();
    h.cors.canPlay();

    expect(h.ctx.sources).toHaveLength(1);
    expect(engine.getState()).toMatchObject({ trackIndex: 1, status: "playing", effectsMode: "cors" });
  });

  it("retries once without crossOrigin on a load error before canplay, and marks synthetic", async () => {
    const { engine, h } = setup([track(1)]);
    engine.play();
    await flush();

    h.cors.fail();

    expect(h.plain.crossOrigin).toBeNull();
    expect(h.plain.src).toBe("https://cdn.test/dz_1/fresh.mp3");
    expect(h.plain.playCalls).toBe(1);
    expect(h.cors.src).toBe("");
    expect(engine.getState().effectsMode).toBe("synthetic");

    h.plain.canPlay();

    expect(engine.getState()).toMatchObject({ status: "playing", effectsMode: "synthetic" });
    expect(h.resolve).toHaveBeenCalledTimes(1);
  });

  it("never creates a source node for the non-CORS element", async () => {
    const { engine, h } = setup([track(1)]);
    engine.play();
    await flush();
    h.cors.fail();
    h.plain.canPlay();

    expect(h.ctx.sources).toHaveLength(0);
    expect(h.ctx.sources.some((source) => source.element === h.plain)).toBe(false);
  });

  it("skips the track when the non-CORS retry also fails", async () => {
    const { engine, h } = setup([track(1), track(2)]);
    engine.play();
    await flush();
    h.cors.fail();
    h.plain.fail();
    await flush();

    expect(noticeTexts(engine)).toEqual(["Skipped “Song 1”: it couldn't be loaded."]);
    expect(engine.getState().trackIndex).toBe(1);
  });

  it("tries CORS again on the next track after a fallback", async () => {
    const { engine, h } = setup([track(1), track(2)]);
    engine.play();
    await flush();
    h.cors.fail();
    h.plain.canPlay();

    h.plain.finish();
    await flush();
    expect(h.cors.src).toBe("https://cdn.test/dz_2/fresh.mp3");
    h.cors.canPlay();

    expect(engine.getState().effectsMode).toBe("cors");
    expect(h.ctx.sources.map((source) => source.element)).toEqual([h.cors]);
  });

  it("falls back to synthetic when the source node cannot be created", async () => {
    const { engine, h } = setup([track(1)]);
    engine.play();
    await flush();
    h.ctx.createMediaElementSource = () => {
      throw new Error("InvalidStateError");
    };
    h.cors.canPlay();
    expect(engine.getState()).toMatchObject({ status: "playing", effectsMode: "synthetic" });
  });

  it("pauses with a notice when the browser blocks playback", async () => {
    const { engine } = setup([track(1)]);
    const blocked = new Error("blocked");
    blocked.name = "NotAllowedError";
    const original = FakeAudio.prototype.play;
    vi.spyOn(FakeAudio.prototype, "play").mockImplementation(function (this: FakeAudio) {
      this.playError = blocked;
      return original.call(this);
    });

    engine.play();
    await flush();

    expect(engine.getState().status).toBe("paused");
    expect(noticeTexts(engine)).toEqual(["Your browser blocked playback. Press Play to start."]);
    vi.restoreAllMocks();
  });
});

describe("PlayerEngine: errors after canplay", () => {
  it("re-resolves once and seeks back to the saved time", async () => {
    const { engine, h } = setup([track(1)]);
    await playAndLoad(engine, h);
    h.cors.tick(42);
    h.resolve.mockResolvedValueOnce([fresh(track(1), "second")]);

    h.cors.fail();
    await flush();

    expect(h.resolve).toHaveBeenCalledTimes(2);
    expect(engine.getState().status).toBe("loading");
    expect(h.cors.src).toBe("https://cdn.test/dz_1/second.mp3");

    h.cors.currentTime = 0;
    h.cors.canPlay();

    expect(h.cors.currentTime).toBe(42);
    expect(engine.getState()).toMatchObject({ status: "playing", currentTime: 42 });
    expect(noticeTexts(engine)).toEqual([]);
  });

  it("skips with a notice when the second attempt fails too", async () => {
    const { engine, h } = setup([track(1), track(2)]);
    await playAndLoad(engine, h);
    h.cors.tick(10);

    h.cors.fail();
    await flush();
    h.cors.canPlay();
    h.cors.fail();
    await flush();

    expect(h.resolve.mock.calls.map((call) => call[0])).toEqual([["dz_1"], ["dz_1"], ["dz_2"]]);
    expect(noticeTexts(engine)).toEqual(["Skipped “Song 1”: playback failed."]);
    expect(engine.getState().trackIndex).toBe(1);
  });

  it("skips with a notice when the track cannot be resolved again", async () => {
    const { engine, h } = setup([track(1), track(2)]);
    await playAndLoad(engine, h);
    h.resolve.mockResolvedValueOnce([]);

    h.cors.fail();
    await flush();

    expect(noticeTexts(engine)).toEqual(["Skipped “Song 1”: playback failed."]);
    expect(engine.getState().trackIndex).toBe(1);
  });

  it("allows one re-resolve for each track", async () => {
    const { engine, h } = setup([track(1), track(2)]);
    await playAndLoad(engine, h);
    h.cors.fail();
    await flush();
    h.cors.canPlay();
    h.cors.finish();
    await flush();
    h.cors.canPlay();

    h.cors.fail();
    await flush();

    expect(engine.getState()).toMatchObject({ trackIndex: 1, status: "loading" });
    expect(noticeTexts(engine)).toEqual([]);
  });

  it("keeps the non-CORS mode when it re-resolves a track that played without CORS", async () => {
    const { engine, h } = setup([track(1)]);
    engine.play();
    await flush();
    h.cors.fail();
    h.plain.canPlay();
    h.plain.tick(7);

    h.plain.fail();
    await flush();
    h.plain.canPlay();

    expect(h.plain.src).toBe("https://cdn.test/dz_1/fresh.mp3");
    expect(h.plain.currentTime).toBe(7);
    expect(h.ctx.sources).toHaveLength(0);
  });
});

describe("PlayerEngine: advancing", () => {
  it("advances to the next track on ended", async () => {
    const { engine, h } = setup([track(1), track(2)]);
    await playAndLoad(engine, h);

    h.cors.finish();
    await flush();

    expect(engine.getState()).toMatchObject({ trackIndex: 1, status: "loading" });
    expect(h.cors.src).toBe("https://cdn.test/dz_2/fresh.mp3");
    h.cors.canPlay();
    expect(engine.getState().status).toBe("playing");
  });

  it("stops at the end of the side and goes back to the first track", async () => {
    const { engine, h } = setup([track(1), track(2)]);
    await playAndLoad(engine, h);
    h.cors.finish();
    await flush();
    h.cors.canPlay();

    h.cors.finish();
    await flush();

    expect(engine.getState()).toMatchObject({ status: "idle", trackIndex: 0, currentTime: 0 });
  });

  it("does not treat the pause that comes before ended as a pause by the user", async () => {
    const { engine, h } = setup([track(1), track(2)]);
    await playAndLoad(engine, h);
    h.cors.finish();
    await flush();
    expect(engine.getState().status).toBe("loading");
  });

  it("follows a pause that comes from outside", async () => {
    const { engine, h } = setup([track(1)]);
    await playAndLoad(engine, h);
    h.cors.paused = true;
    h.cors.emit("pause");
    expect(engine.getState().status).toBe("paused");
  });

  it("pauses and resumes the same element with play()", async () => {
    const { engine, h } = setup([track(1)]);
    await playAndLoad(engine, h);

    engine.pause();
    expect(engine.getState().status).toBe("paused");
    expect(h.cors.paused).toBe(true);

    engine.play();
    expect(engine.getState().status).toBe("playing");
    expect(h.cors.playCalls).toBe(2);
    expect(h.resolve).toHaveBeenCalledTimes(1);
  });
});

describe("PlayerEngine: hold to scrub", () => {
  async function loaded(duration = 200) {
    vi.useFakeTimers();
    const ctx = setup([track(1)]);
    ctx.engine.play();
    await vi.advanceTimersByTimeAsync(0);
    ctx.h.cors.canPlay(duration);
    return ctx;
  }

  it("steps forward by 2s at once and then every 100ms", async () => {
    const { engine, h } = await loaded();
    h.cors.currentTime = 10;

    engine.startScrub("forward");
    expect(h.cors.currentTime).toBe(10 + SCRUB_STEP_SEC);
    expect(engine.getState().scrubbing).toBe("forward");

    vi.advanceTimersByTime(SCRUB_INTERVAL_MS * 3);
    expect(h.cors.currentTime).toBe(10 + SCRUB_STEP_SEC * 4);
    expect(engine.getState().currentTime).toBe(10 + SCRUB_STEP_SEC * 4);
  });

  it("steps backward and stops when released", async () => {
    const { engine, h } = await loaded();
    h.cors.currentTime = 50;

    engine.startScrub("rewind");
    vi.advanceTimersByTime(SCRUB_INTERVAL_MS * 2);
    expect(h.cors.currentTime).toBe(44);

    engine.stopScrub();
    vi.advanceTimersByTime(1000);
    expect(h.cors.currentTime).toBe(44);
    expect(engine.getState().scrubbing).toBeNull();
  });

  it("clamps at the start and at the end", async () => {
    const { engine, h } = await loaded(30);
    h.cors.currentTime = 3;
    engine.startScrub("rewind");
    vi.advanceTimersByTime(500);
    expect(h.cors.currentTime).toBe(0);
    engine.stopScrub();

    h.cors.currentTime = 27;
    engine.startScrub("forward");
    vi.advanceTimersByTime(500);
    expect(h.cors.currentTime).toBe(30);
    engine.stopScrub();
  });

  it("does nothing before a track has loaded", () => {
    vi.useFakeTimers();
    const { engine } = setup([track(1)]);
    engine.startScrub("forward");
    expect(engine.getState().scrubbing).toBeNull();
  });

  it("returns no token when nothing has loaded", () => {
    vi.useFakeTimers();
    const { engine } = setup([track(1)]);
    expect(engine.startScrub("forward")).toBeNull();
  });

  it("ignores a stop with the token of a scrub that was replaced", async () => {
    const { engine, h } = await loaded();
    h.cors.currentTime = 50;

    const first = engine.startScrub("forward");
    const second = engine.startScrub("rewind");
    expect(first).not.toBeNull();
    expect(second).not.toBe(first);

    engine.stopScrub(first ?? undefined);
    expect(engine.getState().scrubbing).toBe("rewind");
    const before = h.cors.currentTime;
    vi.advanceTimersByTime(SCRUB_INTERVAL_MS * 3);
    expect(h.cors.currentTime).toBe(before - SCRUB_STEP_SEC * 3);

    engine.stopScrub(second ?? undefined);
    expect(engine.getState().scrubbing).toBeNull();
  });

  it("ignores a stop with the token of a scrub that has already ended", async () => {
    const { engine } = await loaded();
    const first = engine.startScrub("forward");
    engine.stopScrub(first ?? undefined);
    const second = engine.startScrub("forward");

    engine.stopScrub(first ?? undefined);
    expect(engine.getState().scrubbing).toBe("forward");
    engine.stopScrub(second ?? undefined);
    expect(engine.getState().scrubbing).toBeNull();
  });

  it("stops whichever scrub is running when called without a token", async () => {
    const { engine, h } = await loaded();
    engine.startScrub("forward");
    const second = engine.startScrub("rewind");
    expect(second).not.toBeNull();

    engine.stopScrub();
    expect(engine.getState().scrubbing).toBeNull();
    const at = h.cors.currentTime;
    vi.advanceTimersByTime(1000);
    expect(h.cors.currentTime).toBe(at);
  });

  it("stops scrubbing when the track ends or changes", async () => {
    const { engine, h } = await loaded();
    engine.startScrub("forward");
    engine.pause();
    expect(engine.getState().scrubbing).toBeNull();
    const at = h.cors.currentTime;
    vi.advanceTimersByTime(1000);
    expect(h.cors.currentTime).toBe(at);
  });
});

describe("PlayerEngine: playable length", () => {
  it("is 30s for a preview and duration_sec otherwise, before the length is known", () => {
    const preview = track(1, { duration_sec: 224, playback: { type: "preview", url: "https://x/p.mp3" } });
    const stream = track(2, { duration_sec: 187 });
    const { engine } = setup([preview, stream]);

    expect(engine.getState()).toMatchObject({ playableLength: 30, isPreview: true });
    engine.next();
    expect(engine.getState()).toMatchObject({ playableLength: 187, isPreview: false });
  });

  it("uses audio.duration once it is known", async () => {
    const preview = track(1, { duration_sec: 224, playback: { type: "preview", url: "https://x/p.mp3" } });
    const { engine, h } = setup([preview]);
    await playAndLoad(engine, h, 29.4);
    expect(engine.getState().playableLength).toBe(29.4);
  });

  it("counts the side with playable lengths, ignoring unavailable tracks", async () => {
    const preview = track(1, { duration_sec: 224, playback: { type: "preview", url: "https://x/p.mp3" } });
    const { engine, h } = setup([preview, unavailable(2), track(3, { duration_sec: 100 })]);

    expect(engine.getState()).toMatchObject({ sideLength: 130, sideElapsed: 0 });

    await playAndLoad(engine, h, 29);
    h.cors.tick(10);
    expect(engine.getState()).toMatchObject({ sideLength: 129, sideElapsed: 10 });

    h.cors.finish();
    await flush();
    h.cors.canPlay(100);
    h.cors.tick(5);
    expect(engine.getState()).toMatchObject({ trackIndex: 2, sideElapsed: 29 + 5 });
  });

  it("ignores a duration that is not a usable number", async () => {
    const { engine, h } = setup([track(1, { duration_sec: 187 })]);
    await playAndLoad(engine, h, Number.POSITIVE_INFINITY);
    expect(engine.getState().playableLength).toBe(187);
  });
});

describe("PlayerEngine: store", () => {
  it("notifies subscribers and gives a stable snapshot between changes", async () => {
    const { engine, h } = setup([track(1)]);
    const listener = vi.fn();
    const unsubscribe = engine.subscribe(listener);

    const before = engine.getState();
    expect(engine.getState()).toBe(before);

    engine.play();
    await flush();
    expect(listener).toHaveBeenCalled();
    expect(engine.getState()).not.toBe(before);

    unsubscribe();
    listener.mockClear();
    h.cors.canPlay();
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps notices to the latest five", async () => {
    const tracks = Array.from({ length: 8 }, (_, i) => unavailable(i + 1));
    const { engine } = setup(tracks);
    engine.play();
    await flush();
    expect(noticeTexts(engine)).toHaveLength(5);
  });

  it("reads the live position with getCurrentTime", async () => {
    const { engine, h } = setup([track(1)]);
    await playAndLoad(engine, h);
    h.cors.currentTime = 17.5;
    expect(engine.getCurrentTime()).toBe(17.5);
  });
});
