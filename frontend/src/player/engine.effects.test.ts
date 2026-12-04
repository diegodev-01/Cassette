import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeAudioContext, edges, flush, makeHarness, type FakeNode, type PlayerHarness } from "../test/fakeAudio";
import { makeTrack } from "../test/fixtures";
import type { Track } from "../types/track";
import { DUCK_LEVEL, HISS_LEVEL, renderClick, type ClickKind } from "./effects";
import { PAUSE_SUSPEND_MS, PlayerEngine } from "./engine";

const track = (n: number): Track =>
  makeTrack({
    track_id: `dz_${n}`,
    title: `Song ${n}`,
    duration_sec: 200,
    playback: { type: "stream", url: `https://old.test/${n}.mp3` },
  });

function setup(count = 1, hissSaved = false): { engine: PlayerEngine; h: PlayerHarness } {
  const tracks = Array.from({ length: count }, (_, i) => track(i + 1));
  const h = makeHarness(tracks);
  h.hiss.value = hissSaved;
  const engine = new PlayerEngine(h.deps);
  engine.setSides(tracks);
  return { engine, h };
}

/** Plays the first track through the CORS element. */
async function playCors(engine: PlayerEngine, h: PlayerHarness) {
  engine.play();
  await flush();
  h.cors.canPlay();
}

/** Plays the first track through the non-CORS fallback. */
async function playSynthetic(engine: PlayerEngine, h: PlayerHarness) {
  engine.play();
  await flush();
  h.cors.fail();
  h.plain.canPlay();
}

/** Click sources by the kind of click, identified by the length of their buffer. */
function clicksPlayed(h: PlayerHarness): ClickKind[] {
  const kinds: ClickKind[] = ["play", "stop", "flip", "scrub-start", "scrub-end"];
  const length = (kind: ClickKind) => renderClick(kind, h.ctx.sampleRate).length;
  return h.ctx
    .nodesOf("buffer-source")
    .filter((node) => !node.loop && node.started > 0)
    .map((node) => {
      const size = (node.buffer as unknown as { length: number }).length;
      return kinds.find((kind) => length(kind) === size) as ClickKind;
    });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("PlayerEngine effects: graph", () => {
  it("in CORS mode, routes the music source → musicGain → analyser → master → destination", async () => {
    const { engine, h } = setup();
    await playCors(engine, h);

    const [master, musicGain] = h.ctx.nodesOf("gain");
    const [analyser] = h.ctx.nodesOf("analyser");
    const [source] = h.ctx.sources;
    expect(source.node.connections).toEqual([musicGain]);
    expect(musicGain.connections).toEqual([analyser]);
    expect(analyser.connections).toEqual([master]);
    expect(master.connections).toEqual([h.ctx.destination]);
  });

  it("in synthetic mode, leaves the music out of the graph and keeps the effects in it", async () => {
    const { engine, h } = setup(1, true);
    await playSynthetic(engine, h);

    expect(h.ctx.sources).toHaveLength(0);
    expect(edges(h.ctx).some((edge) => edge.startsWith("media-source"))).toBe(false);
    const [master] = h.ctx.nodesOf("gain");
    expect(master.connections).toEqual([h.ctx.destination]);
    // The synthetic effects still reach the destination: the click and the hiss go to master.
    const hissGain = h.ctx.nodesOf("gain").at(-1) as FakeNode;
    expect(hissGain.connections).toContain(master);
    expect(engine.getState().effectsMode).toBe("synthetic");
  });

  it("builds the graph only when Play creates the context", () => {
    const { engine, h } = setup();
    expect(h.contexts).toHaveLength(0);
    engine.play();
    expect(h.ctx.nodesOf("gain")).toHaveLength(3);
    expect(h.ctx.nodesOf("analyser")).toHaveLength(1);
  });

  it("connects the music straight to the destination when the effects cannot be built", async () => {
    const { engine, h } = setup();
    h.createAudioContext.mockImplementationOnce(() => {
      const ctx = new FakeAudioContext();
      ctx.createGain = () => {
        throw new Error("no gain nodes");
      };
      h.contexts.push(ctx);
      return ctx;
    });

    engine.play();
    await flush();
    h.cors.canPlay();

    expect(h.ctx.sources[0].node.connections).toEqual([h.ctx.destination]);
    expect(engine.getState()).toMatchObject({ status: "playing", effectsMode: "cors" });
    engine.startScrub("forward");
    engine.pause();
    expect(engine.getState().status).toBe("paused");
  });
});

describe("PlayerEngine effects: clicks", () => {
  it("clicks on Play, Pause and Play again", async () => {
    const { engine, h } = setup();
    await playCors(engine, h);
    engine.pause();
    engine.play();
    expect(clicksPlayed(h)).toEqual(["play", "stop", "play"]);
  });

  it("clicks when the side ends", async () => {
    const { engine, h } = setup();
    await playCors(engine, h);
    h.cors.finish();
    await flush();
    expect(clicksPlayed(h)).toEqual(["play", "stop"]);
  });

  it("clicks at the start and at the end of scrubbing", async () => {
    const { engine, h } = setup();
    await playCors(engine, h);

    engine.startScrub("forward");
    expect(clicksPlayed(h)).toEqual(["play", "scrub-start"]);
    engine.stopScrub();
    expect(clicksPlayed(h)).toEqual(["play", "scrub-start", "scrub-end"]);
    engine.stopScrub();
    expect(clicksPlayed(h)).toHaveLength(3);
  });

  it("clicks for a flip on request", async () => {
    const { engine, h } = setup();
    await playCors(engine, h);
    engine.playClick("flip");
    expect(clicksPlayed(h).at(-1)).toBe("flip");
  });

  it("clicks the same way in synthetic mode", async () => {
    const { engine, h } = setup();
    await playSynthetic(engine, h);
    engine.pause();
    expect(clicksPlayed(h)).toEqual(["play", "stop"]);
  });

  it("does not click before the AudioContext exists", () => {
    const { engine, h } = setup(2);
    engine.next();
    engine.startScrub("forward");
    engine.playClick("flip");
    expect(h.contexts).toHaveLength(0);
  });
});

describe("PlayerEngine effects: hiss", () => {
  it("is off by default and does not start any noise", async () => {
    const { engine, h } = setup();
    expect(engine.getState().hiss).toBe(false);
    await playCors(engine, h);
    expect(h.ctx.nodesOf("buffer-source").filter((node) => node.loop)).toHaveLength(0);
  });

  it("saves the preference when it is toggled", () => {
    const { engine, h } = setup();
    engine.setHiss(true);
    expect(engine.getState().hiss).toBe(true);
    expect(h.hiss.saved).toEqual([true]);
    engine.setHiss(true);
    expect(h.hiss.saved).toEqual([true]);
    engine.setHiss(false);
    expect(h.hiss.saved).toEqual([true, false]);
  });

  it("starts from the saved preference", () => {
    const { engine } = setup(1, true);
    expect(engine.getState().hiss).toBe(true);
  });

  it("keeps the preference across engines", () => {
    const first = setup();
    first.engine.setHiss(true);
    const second = new PlayerEngine(first.h.deps);
    expect(second.getState().hiss).toBe(true);
  });

  it("plays the hiss at a low level while playing, and not while paused", async () => {
    const { engine, h } = setup(1, true);
    await playCors(engine, h);

    const hissGain = h.ctx.nodesOf("gain").at(-1) as FakeNode;
    expect(h.ctx.nodesOf("buffer-source").filter((node) => node.loop)).toHaveLength(1);
    expect(hissGain.gain.level).toBe(HISS_LEVEL);

    engine.pause();
    expect(hissGain.gain.level).toBe(0);

    engine.play();
    expect(hissGain.gain.level).toBe(HISS_LEVEL);
  });

  it("follows the toggle while playing", async () => {
    const { engine, h } = setup();
    await playCors(engine, h);

    engine.setHiss(true);
    const hissGain = h.ctx.nodesOf("gain").at(-1) as FakeNode;
    expect(hissGain.gain.level).toBe(HISS_LEVEL);

    engine.setHiss(false);
    expect(hissGain.gain.level).toBe(0);
  });

  it("plays the hiss in synthetic mode too", async () => {
    const { engine, h } = setup(1, true);
    await playSynthetic(engine, h);
    const hissGain = h.ctx.nodesOf("gain").at(-1) as FakeNode;
    expect(hissGain.gain.level).toBe(HISS_LEVEL);
  });
});

describe("PlayerEngine effects: scrubbing", () => {
  it("starts a whine and ducks the music while a button is held, then restores both", async () => {
    const { engine, h } = setup();
    await playCors(engine, h);
    const [, musicGain] = h.ctx.nodesOf("gain");

    engine.startScrub("forward");
    expect(h.ctx.nodesOf("oscillator")).toHaveLength(1);
    expect(h.ctx.nodesOf("oscillator")[0].started).toBe(1);
    expect(musicGain.gain.level).toBe(DUCK_LEVEL);

    engine.stopScrub();
    expect(h.ctx.nodesOf("oscillator")[0].stopped).toBe(1);
    expect(musicGain.gain.level).toBe(1);
  });

  it("ducks the element volume when the music does not go through Web Audio", async () => {
    const { engine, h } = setup();
    await playSynthetic(engine, h);

    engine.startScrub("rewind");
    expect(h.plain.volume).toBe(DUCK_LEVEL);
    expect(h.ctx.nodesOf("oscillator")).toHaveLength(1);

    engine.stopScrub();
    expect(h.plain.volume).toBe(1);
  });

  it("ends the old whine, duck and click once when a new scrub replaces it", async () => {
    const { engine, h } = setup();
    await playCors(engine, h);
    const [, musicGain] = h.ctx.nodesOf("gain");

    const first = engine.startScrub("forward");
    engine.startScrub("rewind");

    const [oldWhine, newWhine] = h.ctx.nodesOf("oscillator");
    expect(oldWhine.stopped).toBe(1);
    expect(newWhine.started).toBe(1);
    expect(newWhine.stopped).toBe(0);
    expect(musicGain.gain.level).toBe(DUCK_LEVEL);
    expect(clicksPlayed(h)).toEqual(["play", "scrub-start", "scrub-end", "scrub-start"]);

    // A late stop from the replaced scrub changes nothing.
    engine.stopScrub(first ?? undefined);
    expect(newWhine.stopped).toBe(0);
    expect(musicGain.gain.level).toBe(DUCK_LEVEL);
    expect(clicksPlayed(h)).toEqual(["play", "scrub-start", "scrub-end", "scrub-start"]);

    engine.stopScrub();
    expect(newWhine.stopped).toBe(1);
    expect(musicGain.gain.level).toBe(1);
    expect(clicksPlayed(h)).toEqual(["play", "scrub-start", "scrub-end", "scrub-start", "scrub-end"]);
  });

  it("stops the whine when the track changes during a scrub", async () => {
    const { engine, h } = setup(2);
    await playCors(engine, h);
    engine.startScrub("forward");
    engine.next();
    await flush();
    expect(h.ctx.nodesOf("oscillator")[0].stopped).toBe(1);
    expect(engine.getState().scrubbing).toBeNull();
  });
});

describe("PlayerEngine effects: spectrum", () => {
  it("reads the music analyser in CORS mode", async () => {
    const { engine, h } = setup();
    await playCors(engine, h);
    h.ctx.nodesOf("analyser")[0].spectrum = 120;
    const bins = new Uint8Array(4);
    expect(engine.getSpectrum(bins)).toBe(true);
    expect(Array.from(bins)).toEqual([120, 120, 120, 120]);
  });

  it("has no signal in synthetic mode without the hiss", async () => {
    const { engine, h } = setup();
    await playSynthetic(engine, h);
    expect(engine.getSpectrum(new Uint8Array(4))).toBe(false);
  });

  it("reads the hiss analyser in synthetic mode with the hiss on", async () => {
    const { engine, h } = setup(1, true);
    await playSynthetic(engine, h);
    h.ctx.nodesOf("analyser")[1].spectrum = 64;
    const bins = new Uint8Array(2);
    expect(engine.getSpectrum(bins)).toBe(true);
    expect(Array.from(bins)).toEqual([64, 64]);
  });

  it("has no signal before the context exists", () => {
    const { engine } = setup();
    expect(engine.getSpectrum(new Uint8Array(4))).toBe(false);
  });
});

describe("PlayerEngine effects: context lifecycle", () => {
  it("suspends the context after being paused for a while", async () => {
    vi.useFakeTimers();
    const { engine, h } = setup();
    engine.play();
    await vi.advanceTimersByTimeAsync(0);
    h.cors.canPlay();

    engine.pause();
    vi.advanceTimersByTime(PAUSE_SUSPEND_MS - 1);
    expect(h.ctx.suspendCalls).toBe(0);
    vi.advanceTimersByTime(1);
    expect(h.ctx.suspendCalls).toBe(1);
    expect(h.ctx.state).toBe("suspended");
  });

  it("does not suspend when playback resumes in time", async () => {
    vi.useFakeTimers();
    const { engine, h } = setup();
    engine.play();
    await vi.advanceTimersByTimeAsync(0);
    h.cors.canPlay();

    engine.pause();
    vi.advanceTimersByTime(PAUSE_SUSPEND_MS - 1000);
    engine.play();
    vi.advanceTimersByTime(PAUSE_SUSPEND_MS * 2);
    expect(h.ctx.suspendCalls).toBe(0);
  });

  it("resumes a suspended context on the next Play", async () => {
    vi.useFakeTimers();
    const { engine, h } = setup();
    engine.play();
    await vi.advanceTimersByTimeAsync(0);
    h.cors.canPlay();
    engine.pause();
    vi.advanceTimersByTime(PAUSE_SUSPEND_MS);
    expect(h.ctx.state).toBe("suspended");

    engine.play();
    expect(h.ctx.state).toBe("running");
  });

  it("suspends and resumes the context on request, such as leaving and returning to the page", async () => {
    const { engine, h } = setup();
    await playCors(engine, h);

    engine.suspendContext();
    expect(h.ctx.suspendCalls).toBe(1);
    engine.resumeContext();
    expect(h.ctx.state).toBe("running");
  });

  it("ignores suspend and resume before the context exists", () => {
    const { engine } = setup();
    expect(() => {
      engine.suspendContext();
      engine.resumeContext();
    }).not.toThrow();
  });

  it("closes the context and the effects on dispose", async () => {
    const { engine, h } = setup(1, true);
    await playCors(engine, h);
    engine.dispose();
    expect(h.ctx.closeCalls).toBe(1);
    expect(h.ctx.nodesOf("gain").every((node) => node.disconnected)).toBe(true);
  });
});
