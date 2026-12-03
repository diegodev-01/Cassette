import { describe, expect, it } from "vitest";
import { FakeAudioContext, FakeNode, edges } from "../test/fakeAudio";
import {
  DUCK_LEVEL,
  EQ_FFT_SIZE,
  HISS_LEVEL,
  TapeEffects,
  WHINE_LEVEL,
  renderClick,
  renderNoise,
  type ClickKind,
} from "./effects";

const KINDS: ClickKind[] = ["play", "stop", "flip", "scrub-start", "scrub-end"];

function energy(samples: Float32Array, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < Math.min(to, samples.length); i += 1) sum += samples[i] ** 2;
  return sum;
}

describe("renderClick", () => {
  it.each(KINDS)("makes a short, bounded, repeatable %s click", (kind) => {
    const samples = renderClick(kind, 8000);
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.length).toBeLessThan(8000 * 0.25);
    expect(samples.every((value) => value >= -1 && value <= 1)).toBe(true);
    expect(energy(samples, 0, samples.length)).toBeGreaterThan(0);
    expect(Array.from(renderClick(kind, 8000))).toEqual(Array.from(samples));
  });

  it("fades out", () => {
    const samples = renderClick("play", 8000);
    const half = Math.floor(samples.length / 2);
    expect(energy(samples, 0, half)).toBeGreaterThan(energy(samples, half, samples.length) * 10);
  });

  it("gives each kind its own sound", () => {
    const sounds = KINDS.map((kind) => Array.from(renderClick(kind, 8000)).join(","));
    expect(new Set(sounds).size).toBe(KINDS.length);
  });

  it("makes the flip click twice", () => {
    const samples = renderClick("flip", 8000);
    const second = Math.round(0.075 * 8000);
    expect(energy(samples, second, second + 80)).toBeGreaterThan(0.1);
  });

  it("scales with the sample rate", () => {
    expect(renderClick("play", 16000).length).toBe(renderClick("play", 8000).length * 2);
  });
});

describe("renderNoise", () => {
  it("fills the requested length with values in range", () => {
    const noise = renderNoise(2, 1000);
    expect(noise).toHaveLength(2000);
    expect(noise.every((value) => value >= -1 && value <= 1)).toBe(true);
    expect(new Set(noise).size).toBeGreaterThan(1000);
  });
});

describe("TapeEffects graph", () => {
  function build() {
    const ctx = new FakeAudioContext();
    const fx = new TapeEffects(ctx);
    const [master, musicGain, clickGain] = ctx.nodesOf("gain");
    const [analyser] = ctx.nodesOf("analyser");
    return { ctx, fx, master, musicGain, clickGain, analyser };
  }

  it("wires music gain → analyser → master → destination, with the clicks into master", () => {
    const { ctx, master, musicGain, clickGain, analyser } = build();
    expect(musicGain.connections).toEqual([analyser]);
    expect(analyser.connections).toEqual([master]);
    expect(master.connections).toEqual([ctx.destination]);
    expect(clickGain.connections).toEqual([master]);
    expect(analyser.fftSize).toBe(EQ_FFT_SIZE);
  });

  it("puts the music source in front of the music gain", () => {
    const { fx, musicGain } = build();
    const source = new FakeNode("media-source");
    fx.connectMusic(source);
    expect(source.connections).toEqual([musicGain]);
  });

  it("makes nothing else until an effect is used", () => {
    const { ctx } = build();
    expect(ctx.nodesOf("buffer-source")).toHaveLength(0);
    expect(ctx.nodesOf("oscillator")).toHaveLength(0);
    expect(edges(ctx)).toHaveLength(4);
  });

  it("plays each click from a short synthesized buffer through the click gain, once", () => {
    const { ctx, fx, clickGain } = build();
    fx.click("play");
    fx.click("play");
    fx.click("stop");

    const sources = ctx.nodesOf("buffer-source");
    expect(sources).toHaveLength(3);
    expect(sources.every((node) => node.started === 1 && node.connections[0] === clickGain)).toBe(true);
    // The buffer of a kind is made once and reused.
    expect(ctx.buffers).toHaveLength(2);
    expect(ctx.buffers[0].data.some((value) => value !== 0)).toBe(true);
    expect(sources[0].buffer).toBe(sources[1].buffer);
    expect(sources[2].buffer).not.toBe(sources[0].buffer);
  });

  it("releases a click source when it ends", () => {
    const { ctx, fx } = build();
    fx.click("flip");
    const [source] = ctx.nodesOf("buffer-source");
    source.end();
    expect(source.disconnected).toBe(true);
  });

  it("does not throw when a click cannot be made", () => {
    const { ctx, fx } = build();
    ctx.createBufferSource = () => {
      throw new Error("closed");
    };
    expect(() => fx.click("play")).not.toThrow();
  });

  it("starts a looping, filtered noise for the hiss at a low level, only after it is turned on", () => {
    const { ctx, fx, master } = build();
    expect(ctx.nodesOf("buffer-source")).toHaveLength(0);

    fx.setHiss(true);

    const [source] = ctx.nodesOf("buffer-source");
    const [filter] = ctx.nodesOf("filter");
    const [, , , hissGain] = ctx.nodesOf("gain");
    expect(source.loop).toBe(true);
    expect(source.started).toBe(1);
    expect(filter.type).toBe("highpass");
    expect(source.connections).toEqual([filter]);
    expect(filter.connections).toEqual([hissGain]);
    expect(hissGain.connections).toContain(master);
    expect(hissGain.gain.level).toBe(HISS_LEVEL);
    expect(HISS_LEVEL).toBeLessThanOrEqual(0.05);
    expect(fx.hissActive).toBe(true);
  });

  it("turns the hiss down without stopping the noise, and reuses it", () => {
    const { ctx, fx } = build();
    fx.setHiss(true);
    fx.setHiss(false);
    const [, , , hissGain] = ctx.nodesOf("gain");
    expect(hissGain.gain.level).toBe(0);
    expect(fx.hissActive).toBe(false);

    fx.setHiss(true);
    expect(ctx.nodesOf("buffer-source")).toHaveLength(1);
    expect(hissGain.gain.level).toBe(HISS_LEVEL);
  });

  it("reads the hiss analyser only while the hiss is on", () => {
    const { ctx, fx } = build();
    const bins = new Uint8Array(4);
    expect(fx.readHiss(bins)).toBe(false);
    fx.setHiss(true);
    ctx.nodesOf("analyser")[1].spectrum = 90;
    expect(fx.readHiss(bins)).toBe(true);
    expect(Array.from(bins)).toEqual([90, 90, 90, 90]);
    fx.setHiss(false);
    expect(fx.readHiss(bins)).toBe(false);
  });

  it("reads the music analyser", () => {
    const { ctx, fx } = build();
    ctx.nodesOf("analyser")[0].spectrum = 200;
    const bins = new Uint8Array(3);
    fx.readMusic(bins);
    expect(Array.from(bins)).toEqual([200, 200, 200]);
  });

  it("makes a whine from an oscillator and filtered noise, and fades it out on stop", () => {
    const { ctx, fx, master } = build();
    fx.startWhine("forward");

    const [oscillator] = ctx.nodesOf("oscillator");
    const [noise] = ctx.nodesOf("buffer-source");
    expect(oscillator.started).toBe(1);
    expect(noise.started).toBe(1);
    expect(noise.loop).toBe(true);
    expect(ctx.nodesOf("filter").map((filter) => filter.type)).toEqual(["lowpass", "bandpass"]);
    const whineGain = ctx.nodesOf("gain").at(-1) as FakeNode;
    expect(whineGain.connections).toEqual([master]);
    expect(whineGain.gain.level).toBe(WHINE_LEVEL);

    fx.stopWhine();
    expect(whineGain.gain.level).toBe(0);
    expect(oscillator.stopped).toBe(1);
    expect(noise.stopped).toBe(1);
    oscillator.end();
    expect(oscillator.disconnected).toBe(true);
  });

  it("pitches the rewind whine below the fast-forward whine", () => {
    const forward = build();
    forward.fx.startWhine("forward");
    const rewind = build();
    rewind.fx.startWhine("rewind");
    const pitch = (ctx: FakeAudioContext) => ctx.nodesOf("oscillator")[0].frequency.level;
    expect(pitch(rewind.ctx)).toBeLessThan(pitch(forward.ctx));
  });

  it("stops the old whine before starting a new one, and stopping twice is harmless", () => {
    const { ctx, fx } = build();
    fx.startWhine("forward");
    fx.startWhine("rewind");
    expect(ctx.nodesOf("oscillator")[0].stopped).toBe(1);
    fx.stopWhine();
    fx.stopWhine();
    expect(ctx.nodesOf("oscillator")[1].stopped).toBe(1);
  });

  it("ducks the music and brings it back", () => {
    const { fx, musicGain } = build();
    fx.duck(true);
    expect(musicGain.gain.level).toBe(DUCK_LEVEL);
    fx.duck(true);
    expect(musicGain.gain.targets).toHaveLength(1);
    fx.duck(false);
    expect(musicGain.gain.level).toBe(1);
  });

  it("disconnects everything and stops the noise on dispose", () => {
    const { ctx, fx, master, musicGain, clickGain, analyser } = build();
    fx.setHiss(true);
    fx.dispose();
    expect([master, musicGain, clickGain, analyser].every((node) => node.disconnected)).toBe(true);
    expect(ctx.nodesOf("buffer-source")[0].stopped).toBe(1);
    expect(fx.hissActive).toBe(false);
  });
});
