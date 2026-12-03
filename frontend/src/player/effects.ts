import type {
  AnalyserNodeLike,
  AudioBufferLike,
  AudioContextLike,
  AudioNodeLike,
  BufferSourceNodeLike,
  GainNodeLike,
  OscillatorNodeLike,
  ScrubDirection,
} from "./types";

export type ClickKind = "play" | "stop" | "flip" | "scrub-start" | "scrub-end";

/** Analyser size. It gives `EQ_BIN_COUNT` frequency bins. */
export const EQ_FFT_SIZE = 64;
export const EQ_BIN_COUNT = EQ_FFT_SIZE / 2;

/** Music level while a scrub button is held. */
export const DUCK_LEVEL = 0.25;
export const HISS_LEVEL = 0.02;
export const WHINE_LEVEL = 0.06;
const CLICK_LEVEL = 0.5;
const NOISE_SECONDS = 2;
const FADE = 0.03;

interface ClickShape {
  /** Buffer length in seconds. */
  length: number;
  /** Start of each click in seconds. */
  bursts: readonly number[];
  /** Time constant of the decay in seconds. */
  decay: number;
  level: number;
  /** Frequency of the low thump under the noise, in Hz. */
  thump: number;
  seed: number;
}

const CLICKS: Record<ClickKind, ClickShape> = {
  play: { length: 0.07, bursts: [0], decay: 0.012, level: 0.9, thump: 90, seed: 11 },
  stop: { length: 0.06, bursts: [0], decay: 0.008, level: 0.7, thump: 140, seed: 23 },
  flip: { length: 0.16, bursts: [0, 0.075], decay: 0.014, level: 0.8, thump: 70, seed: 37 },
  "scrub-start": { length: 0.04, bursts: [0], decay: 0.005, level: 0.5, thump: 200, seed: 41 },
  "scrub-end": { length: 0.05, bursts: [0], decay: 0.006, level: 0.5, thump: 160, seed: 53 },
};

/** A small repeatable noise source, so the same click always sounds the same. */
function noiseGenerator(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 0xffffffff) * 2 - 1;
  };
}

/** The samples of one mechanical click: a short noise burst with a low thump, fading out. */
export function renderClick(kind: ClickKind, sampleRate: number): Float32Array {
  const shape = CLICKS[kind];
  const samples = new Float32Array(Math.max(1, Math.round(shape.length * sampleRate)));
  const noise = noiseGenerator(shape.seed);
  for (const start of shape.bursts) {
    const first = Math.round(start * sampleRate);
    for (let i = first; i < samples.length; i += 1) {
      const t = (i - first) / sampleRate;
      const envelope = Math.exp(-t / shape.decay);
      const thump = Math.sin(2 * Math.PI * shape.thump * t) * 0.6;
      samples[i] += (noise() * 0.7 + thump) * envelope * shape.level;
    }
  }
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.max(-1, Math.min(1, samples[i]));
  return samples;
}

/** Looping white noise for the hiss and the whine. */
export function renderNoise(seconds: number, sampleRate: number): Float32Array {
  const samples = new Float32Array(Math.max(1, Math.round(seconds * sampleRate)));
  const noise = noiseGenerator(97);
  for (let i = 0; i < samples.length; i += 1) samples[i] = noise();
  return samples;
}

interface NoiseLoop {
  source: BufferSourceNodeLike;
  gain: GainNodeLike;
  analyser: AnalyserNodeLike;
  nodes: AudioNodeLike[];
}

interface Whine {
  oscillator: OscillatorNodeLike;
  noise: BufferSourceNodeLike;
  gain: GainNodeLike;
  nodes: AudioNodeLike[];
}

/**
 * Everything the player makes with Web Audio besides the music itself. All sounds are
 * generated here, so they work for every source. The graph is
 *
 *     music source → musicGain → analyser → master → destination
 *     clicks, hiss, whine ───────────────────────────↗
 *
 * In CORS mode the music source is connected with `connectMusic`. In synthetic mode the
 * element plays directly, and only the clicks, hiss and whine go through this graph.
 */
export class TapeEffects {
  /** Reads the music in CORS mode. */
  readonly analyser: AnalyserNodeLike;

  private readonly ctx: AudioContextLike;
  private readonly master: GainNodeLike;
  private readonly musicGain: GainNodeLike;
  private readonly clickGain: GainNodeLike;
  private readonly clickBuffers = new Map<ClickKind, AudioBufferLike>();
  private noiseBuffer: AudioBufferLike | null = null;
  private hiss: NoiseLoop | null = null;
  private hissOn = false;
  private whine: Whine | null = null;
  private ducked = false;

  constructor(ctx: AudioContextLike) {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.musicGain = ctx.createGain();
    this.clickGain = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = EQ_FFT_SIZE;
    this.clickGain.gain.value = CLICK_LEVEL;

    this.musicGain.connect(this.analyser);
    this.analyser.connect(this.master);
    this.clickGain.connect(this.master);
    this.master.connect(ctx.destination);
  }

  /** Routes the music element's source node through the graph. CORS mode only. */
  connectMusic(source: AudioNodeLike): void {
    source.connect(this.musicGain);
  }

  /** A short mechanical click. Never throws: a failed effect must not stop the music. */
  click(kind: ClickKind): void {
    try {
      let buffer = this.clickBuffers.get(kind);
      if (!buffer) {
        const samples = renderClick(kind, this.ctx.sampleRate);
        buffer = this.ctx.createBuffer(1, samples.length, this.ctx.sampleRate);
        buffer.getChannelData(0).set(samples);
        this.clickBuffers.set(kind, buffer);
      }
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.clickGain);
      source.onended = () => source.disconnect();
      source.start();
    } catch {
      // Effects are optional.
    }
  }

  private noise(): AudioBufferLike {
    if (!this.noiseBuffer) {
      const samples = renderNoise(NOISE_SECONDS, this.ctx.sampleRate);
      this.noiseBuffer = this.ctx.createBuffer(1, samples.length, this.ctx.sampleRate);
      this.noiseBuffer.getChannelData(0).set(samples);
    }
    return this.noiseBuffer;
  }

  private loopingNoise(): BufferSourceNodeLike {
    const source = this.ctx.createBufferSource();
    source.buffer = this.noise();
    source.loop = true;
    return source;
  }

  /** Turns the analog hiss up or down. The noise starts the first time it is turned on. */
  setHiss(on: boolean): void {
    if (on === this.hissOn) return;
    this.hissOn = on;
    try {
      if (on && !this.hiss) {
        const source = this.loopingNoise();
        const filter = this.ctx.createBiquadFilter();
        filter.type = "highpass";
        filter.frequency.value = 3000;
        filter.Q.value = 0.7;
        const gain = this.ctx.createGain();
        gain.gain.value = 0;
        const analyser = this.ctx.createAnalyser();
        analyser.fftSize = EQ_FFT_SIZE;
        source.connect(filter);
        filter.connect(gain);
        gain.connect(this.master);
        gain.connect(analyser);
        source.start();
        this.hiss = { source, gain, analyser, nodes: [source, filter, gain, analyser] };
      }
      this.hiss?.gain.gain.setTargetAtTime(on ? HISS_LEVEL : 0, this.ctx.currentTime, FADE);
    } catch {
      this.hissOn = false;
    }
  }

  get hissActive(): boolean {
    return this.hissOn && this.hiss !== null;
  }

  /** The synthesized whine of a fast-forwarding or rewinding tape: an oscillator and filtered noise. */
  startWhine(direction: ScrubDirection): void {
    this.stopWhine();
    try {
      const now = this.ctx.currentTime;
      const base = direction === "forward" ? 260 : 190;

      const oscillator = this.ctx.createOscillator();
      oscillator.type = "sawtooth";
      oscillator.frequency.value = base * 0.6;
      oscillator.frequency.setTargetAtTime(base, now, 0.15);
      const oscillatorFilter = this.ctx.createBiquadFilter();
      oscillatorFilter.type = "lowpass";
      oscillatorFilter.frequency.value = 900;

      const noise = this.loopingNoise();
      const noiseFilter = this.ctx.createBiquadFilter();
      noiseFilter.type = "bandpass";
      noiseFilter.frequency.value = 2200;
      noiseFilter.Q.value = 1.2;
      const noiseGain = this.ctx.createGain();
      noiseGain.gain.value = 0.5;

      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      gain.gain.setTargetAtTime(WHINE_LEVEL, now, FADE);

      oscillator.connect(oscillatorFilter);
      oscillatorFilter.connect(gain);
      noise.connect(noiseFilter);
      noiseFilter.connect(noiseGain);
      noiseGain.connect(gain);
      gain.connect(this.master);
      oscillator.start();
      noise.start();

      this.whine = {
        oscillator,
        noise,
        gain,
        nodes: [oscillator, oscillatorFilter, noise, noiseFilter, noiseGain, gain],
      };
    } catch {
      this.whine = null;
    }
  }

  stopWhine(): void {
    const whine = this.whine;
    if (!whine) return;
    this.whine = null;
    try {
      const now = this.ctx.currentTime;
      whine.gain.gain.setTargetAtTime(0, now, FADE);
      whine.oscillator.onended = () => {
        for (const node of whine.nodes) node.disconnect();
      };
      whine.oscillator.stop(now + 0.2);
      whine.noise.stop(now + 0.2);
    } catch {
      // Already stopped.
    }
  }

  /** Lowers the music while a scrub button is held, and brings it back after. */
  duck(on: boolean): void {
    if (on === this.ducked) return;
    this.ducked = on;
    try {
      this.musicGain.gain.setTargetAtTime(on ? DUCK_LEVEL : 1, this.ctx.currentTime, FADE);
    } catch {
      // Effects are optional.
    }
  }

  /** Fills `target` from the music analyser (CORS mode). */
  readMusic(target: Uint8Array): void {
    this.analyser.getByteFrequencyData(target);
  }

  /** Fills `target` from the hiss analyser. `false` when the hiss is off. */
  readHiss(target: Uint8Array): boolean {
    if (!this.hiss || !this.hissOn) return false;
    this.hiss.analyser.getByteFrequencyData(target);
    return true;
  }

  dispose(): void {
    this.stopWhine();
    try {
      this.hiss?.source.stop();
    } catch {
      // Already stopped.
    }
    const hissNodes = this.hiss?.nodes ?? [];
    for (const node of [...hissNodes, this.master, this.musicGain, this.clickGain, this.analyser]) {
      try {
        node.disconnect();
      } catch {
        // Already disconnected.
      }
    }
    this.hiss = null;
    this.hissOn = false;
  }
}
