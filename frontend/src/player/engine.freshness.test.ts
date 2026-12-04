import { describe, expect, it } from "vitest";
import { flush, fresh, makeHarness, resolvedAgo, type PlayerHarness } from "../test/fakeAudio";
import { makeTrack } from "../test/fixtures";
import type { Track } from "../types/track";
import { PLAYBACK_URL_MAX_AGE_MS, PlayerEngine } from "./engine";

const MINUTE = 60 * 1000;

const track = (n: number, overrides: Partial<Track> = {}) =>
  makeTrack({
    track_id: `dz_${n}`,
    title: `Song ${n}`,
    duration_sec: 200,
    playback: { type: "stream", url: `https://old.test/${n}.mp3` },
    ...overrides,
  });

/** A queue track that a batch resolve stamped `ageMs` ago. */
const batched = (h: PlayerHarness, n: number, ageMs: number) =>
  resolvedAgo(track(n), h.clock.value, ageMs);

/** Elements are created only when a URL is loaded, so a request still pending means none exist. */
const playCalls = (h: PlayerHarness) => h.audios.reduce((total, audio) => total + audio.playCalls, 0);

function setup(build: (h: PlayerHarness) => Track[]): { engine: PlayerEngine; h: PlayerHarness } {
  const h = makeHarness([1, 2, 3, 4].map((n) => track(n)));
  const engine = new PlayerEngine(h.deps);
  engine.setSides(build(h));
  return { engine, h };
}

describe("PlayerEngine: playing inside the gesture", () => {
  it("keeps the freshness window at 10 minutes", () => {
    expect(PLAYBACK_URL_MAX_AGE_MS).toBe(10 * MINUTE);
  });

  it("calls audio.play() synchronously for a fresh URL, with no request", () => {
    const { engine, h } = setup((h) => [batched(h, 1, 2 * MINUTE)]);

    engine.play();
    // No await between the click and these checks.
    expect(h.cors.playCalls).toBe(1);
    expect(h.cors.src).toBe("https://cdn.test/dz_1/batch.mp3");
    expect(h.resolve).not.toHaveBeenCalled();
    expect(engine.getState()).toMatchObject({ status: "loading" });
    expect(engine.getState().track?.playback.resolvedAt).toBe(h.clock.value - 2 * MINUTE);
  });

  it("creates and resumes the AudioContext in the same call", () => {
    const { engine, h } = setup((h) => [batched(h, 1, MINUTE)]);
    engine.play();
    expect(h.createAudioContext).toHaveBeenCalledTimes(1);
    expect(h.ctx.resumeCalls).toBe(1);
    expect(h.cors.playCalls).toBe(1);
  });

  it("plays the fresh URL through CORS and reaches playing on canplay", async () => {
    const { engine, h } = setup((h) => [batched(h, 1, MINUTE)]);
    engine.play();
    h.cors.canPlay();
    await flush();
    expect(engine.getState()).toMatchObject({ status: "playing", effectsMode: "cors" });
  });

  it("treats a URL one millisecond younger than the limit as fresh", () => {
    const { engine, h } = setup((h) => [batched(h, 1, PLAYBACK_URL_MAX_AGE_MS - 1)]);
    engine.play();
    expect(h.cors.playCalls).toBe(1);
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it("resolves first when the URL is exactly at the limit", async () => {
    const { engine, h } = setup((h) => [batched(h, 1, PLAYBACK_URL_MAX_AGE_MS)]);
    engine.play();
    expect(playCalls(h)).toBe(0);
    expect(h.resolve).toHaveBeenCalledWith(["dz_1"]);
    await flush();
    expect(h.cors.playCalls).toBe(1);
  });

  it("resolves first for a stale URL, and plays the new one after the request", async () => {
    const { engine, h } = setup((h) => [batched(h, 1, 11 * MINUTE)]);

    engine.play();
    expect(playCalls(h)).toBe(0);
    expect(h.audios).toHaveLength(0);
    expect(h.resolve).toHaveBeenCalledTimes(1);
    expect(engine.getState().status).toBe("loading");

    await flush();
    expect(h.cors.src).toBe("https://cdn.test/dz_1/fresh.mp3");
    expect(h.cors.playCalls).toBe(1);
  });

  it("resolves first when the track has no timestamp", async () => {
    const { engine, h } = setup(() => [track(1)]);
    engine.play();
    expect(playCalls(h)).toBe(0);
    expect(h.resolve).toHaveBeenCalledTimes(1);
    await flush();
    expect(h.cors.src).toBe("https://cdn.test/dz_1/fresh.mp3");
  });

  it("resolves first when the timestamp is in the future", () => {
    const { engine, h } = setup((h) => [batched(h, 1, -5 * MINUTE)]);
    engine.play();
    expect(playCalls(h)).toBe(0);
    expect(h.resolve).toHaveBeenCalledTimes(1);
  });

  it("does not play a track with a fresh timestamp but no playable URL", () => {
    const { engine, h } = setup((h) => {
      const base = batched(h, 1, MINUTE);
      return [{ ...base, playback: { type: "external_only", url: null, resolvedAt: base.playback.resolvedAt } }];
    });
    engine.play();
    // The only track cannot play, so the side ends with a notice and nothing is requested.
    expect(h.cors).toBeUndefined();
    expect(engine.getState().status).toBe("idle");
  });

  it("stamps a per-track resolve and reuses it at the next Play within the window", async () => {
    const { engine, h } = setup(() => [track(1)]);
    engine.play();
    await flush();
    expect(engine.getState().track?.playback.resolvedAt).toBe(h.clock.value);
    h.cors.canPlay();
    h.cors.finish(); // the side ends and the deck stops

    h.clock.value += 9 * MINUTE;
    engine.play();
    expect(h.resolve).toHaveBeenCalledTimes(1);
    expect(h.cors.src).toBe("https://cdn.test/dz_1/fresh.mp3");
  });

  it("resolves again at the next Play once the per-track stamp is stale", async () => {
    const { engine, h } = setup(() => [track(1)]);
    engine.play();
    await flush();
    h.cors.canPlay();
    h.cors.finish();

    h.clock.value += 11 * MINUTE;
    h.resolve.mockResolvedValueOnce([fresh(track(1), "later")]);
    engine.play();
    expect(h.resolve).toHaveBeenCalledTimes(2);
    await flush();
    expect(h.cors.src).toBe("https://cdn.test/dz_1/later.mp3");
  });

  it("prefers the newer of the batch URL and its own resolve", async () => {
    const { engine, h } = setup((h) => [batched(h, 1, 9 * MINUTE)]);
    engine.play();
    expect(h.cors.src).toBe("https://cdn.test/dz_1/batch.mp3");
    h.cors.canPlay();
    h.cors.fail();
    await flush();
    // The error re-resolve stamped a newer URL.
    expect(h.cors.src).toBe("https://cdn.test/dz_1/fresh.mp3");
    h.cors.canPlay();
    h.cors.finish();

    h.clock.value += 5 * MINUTE; // the batch URL is now 14 minutes old, the re-resolved one 5
    engine.setSides([batched(h, 1, 14 * MINUTE)]);
    engine.play();
    expect(h.cors.src).toBe("https://cdn.test/dz_1/fresh.mp3");
    expect(h.cors.playCalls).toBe(3);
    expect(h.resolve).toHaveBeenCalledTimes(1);
  });

  it("resumes a paused track with audio.play() in the call", async () => {
    const { engine, h } = setup((h) => [batched(h, 1, MINUTE)]);
    engine.play();
    h.cors.canPlay();
    await flush();
    engine.pause();
    const before = h.cors.playCalls;

    engine.play();
    expect(h.cors.playCalls).toBe(before + 1);
    expect(h.resolve).not.toHaveBeenCalled();
  });
});

describe("PlayerEngine: auto-advance with fresh and stale URLs", () => {
  it("plays a fresh next track in the ended handler, and resolves a stale one first", async () => {
    const { engine, h } = setup((h) => [
      batched(h, 1, MINUTE),
      batched(h, 2, 3 * MINUTE),
      batched(h, 3, 12 * MINUTE),
    ]);
    engine.play();
    h.cors.canPlay();
    await flush();
    expect(h.cors.playCalls).toBe(1);

    // Track 2 is fresh: the element starts inside the event, with no request.
    h.cors.finish();
    expect(engine.getState().trackIndex).toBe(1);
    expect(h.cors.src).toBe("https://cdn.test/dz_2/batch.mp3");
    expect(h.cors.playCalls).toBe(2);
    expect(h.resolve).not.toHaveBeenCalled();
    h.cors.canPlay();

    // Track 3 is stale: it is resolved, and plays after the request.
    h.cors.finish();
    expect(engine.getState().trackIndex).toBe(2);
    expect(h.cors.playCalls).toBe(2);
    expect(h.resolve).toHaveBeenCalledTimes(1);
    expect(h.resolve).toHaveBeenCalledWith(["dz_3"]);
    await flush();
    expect(h.cors.src).toBe("https://cdn.test/dz_3/fresh.mp3");
    expect(h.cors.playCalls).toBe(3);
  });

  it("uses the same rule for the Next button while playing", async () => {
    const { engine, h } = setup((h) => [batched(h, 1, MINUTE), batched(h, 2, MINUTE)]);
    engine.play();
    h.cors.canPlay();
    await flush();

    engine.next();
    expect(h.cors.src).toBe("https://cdn.test/dz_2/batch.mp3");
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it("skips an unavailable track and still plays a fresh one after it", async () => {
    const { engine, h } = setup((h) => [
      batched(h, 1, MINUTE),
      track(2, { playback: { type: "external_only", url: null } }),
      batched(h, 3, MINUTE),
    ]);
    engine.play();
    h.cors.canPlay();
    await flush();

    h.cors.finish();
    expect(engine.getState().trackIndex).toBe(2);
    expect(h.cors.src).toBe("https://cdn.test/dz_3/batch.mp3");
    expect(h.resolve).not.toHaveBeenCalled();
  });
});

describe("PlayerEngine: errors still re-resolve once", () => {
  it("re-resolves a playback error on a fresh URL and seeks back", async () => {
    const { engine, h } = setup((h) => [batched(h, 1, MINUTE)]);
    engine.play();
    h.cors.canPlay();
    await flush();
    h.cors.tick(42);
    h.resolve.mockResolvedValueOnce([fresh(track(1), "second")]);

    h.cors.fail();
    await flush();

    expect(h.resolve).toHaveBeenCalledTimes(1);
    expect(h.cors.src).toBe("https://cdn.test/dz_1/second.mp3");
    h.cors.currentTime = 0;
    h.cors.canPlay();
    expect(h.cors.currentTime).toBe(42);
    expect(engine.getState()).toMatchObject({ status: "playing", currentTime: 42 });
  });

  it("skips after a second playback error", async () => {
    const { engine, h } = setup((h) => [batched(h, 1, MINUTE), batched(h, 2, MINUTE)]);
    engine.play();
    h.cors.canPlay();
    await flush();
    h.cors.fail();
    await flush();
    h.cors.canPlay();
    h.cors.fail();
    await flush();

    expect(h.resolve).toHaveBeenCalledTimes(1);
    expect(engine.getState().trackIndex).toBe(1);
    expect(engine.getState().notices.map((n) => n.text)).toEqual([
      "Skipped “Song 1”: playback failed.",
    ]);
  });

  it("re-resolves once when a fresh-looking URL fails to load before canplay", async () => {
    const { engine, h } = setup((h) => [batched(h, 1, 9 * MINUTE)]);
    engine.play();
    expect(h.cors.src).toBe("https://cdn.test/dz_1/batch.mp3");

    // The CORS load fails, and the retry without CORS fails on the same URL.
    h.cors.fail();
    expect(h.plain.src).toBe("https://cdn.test/dz_1/batch.mp3");
    expect(h.resolve).not.toHaveBeenCalled();
    h.plain.fail();
    await flush();

    expect(h.resolve).toHaveBeenCalledTimes(1);
    expect(h.plain.src).toBe("https://cdn.test/dz_1/fresh.mp3");
    expect(h.plain.playCalls).toBe(2);
    h.plain.canPlay();
    expect(engine.getState()).toMatchObject({ status: "playing", effectsMode: "synthetic" });
  });

  it("skips when the load error persists after the one re-resolve", async () => {
    const { engine, h } = setup((h) => [batched(h, 1, MINUTE), batched(h, 2, MINUTE)]);
    engine.play();
    h.cors.fail();
    h.plain.fail();
    await flush();
    h.plain.fail();
    await flush();

    expect(h.resolve).toHaveBeenCalledTimes(1);
    expect(engine.getState().trackIndex).toBe(1);
    expect(engine.getState().notices.map((n) => n.text)).toEqual([
      "Skipped “Song 1”: it couldn't be loaded.",
    ]);
  });

  it("does not re-resolve a load error on a URL that was just resolved", async () => {
    const { engine, h } = setup(() => [track(1), track(2)]);
    engine.play();
    await flush();
    h.cors.fail();
    h.plain.fail();
    await flush();

    expect(engine.getState().notices.map((n) => n.text)).toEqual([
      "Skipped “Song 1”: it couldn't be loaded.",
    ]);
    expect(h.resolve.mock.calls.map((call) => call[0])).toEqual([["dz_1"], ["dz_2"]]);
  });
});
