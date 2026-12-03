import { vi } from "vitest";
import type {
  AnalyserNodeLike,
  AudioBufferLike,
  AudioContextLike,
  AudioEventName,
  AudioLike,
  AudioNodeLike,
  AudioParamLike,
  BiquadFilterNodeLike,
  BufferSourceNodeLike,
  GainNodeLike,
  OscillatorNodeLike,
  PlayerDeps,
} from "../player/types";
import type { Track } from "../types/track";

/** An audio element that does nothing by itself. Tests fire its events. */
export class FakeAudio implements AudioLike {
  src = "";
  crossOrigin: string | null = null;
  preload = "";
  volume = 1;
  currentTime = 0;
  duration = Number.NaN;
  paused = true;
  ended = false;
  playCalls = 0;
  playError: Error | null = null;
  private readonly listeners = new Map<AudioEventName, Set<() => void>>();

  play(): Promise<void> {
    this.playCalls += 1;
    if (this.playError) return Promise.reject(this.playError);
    this.paused = false;
    return Promise.resolve();
  }

  pause(): void {
    this.paused = true;
  }

  load(): void {}

  removeAttribute(name: string): void {
    if (name === "src") this.src = "";
  }

  addEventListener(type: AudioEventName, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: AudioEventName, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  listenerCount(): number {
    return [...this.listeners.values()].reduce((total, set) => total + set.size, 0);
  }

  emit(type: AudioEventName): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }

  /** The media is loaded: the browser reports its length and that it can play. */
  canPlay(duration = 200): void {
    this.duration = duration;
    this.emit("durationchange");
    this.emit("canplay");
  }

  fail(): void {
    this.emit("error");
  }

  /** Playback reaches the end of the media. */
  finish(): void {
    this.ended = true;
    this.paused = true;
    this.currentTime = this.duration;
    this.emit("pause");
    this.emit("ended");
    this.ended = false;
  }

  tick(time: number): void {
    this.currentTime = time;
    this.emit("timeupdate");
  }
}

export class FakeParam implements AudioParamLike {
  value = 0;
  readonly targets: { target: number; time: number; constant: number }[] = [];
  setTargetAtTime(target: number, time: number, constant: number): void {
    this.targets.push({ target, time, constant });
  }
  /** The last level the param was told to move to, or its value. */
  get level(): number {
    return this.targets.at(-1)?.target ?? this.value;
  }
}

export class FakeBuffer implements AudioBufferLike {
  readonly data: Float32Array;
  constructor(
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.data = new Float32Array(length);
  }
  getChannelData(): Float32Array {
    return this.data;
  }
}

/** One class for every node type. `kind` names it, and `connect` records the edges. */
export class FakeNode
  implements
    GainNodeLike,
    AnalyserNodeLike,
    BiquadFilterNodeLike,
    BufferSourceNodeLike,
    OscillatorNodeLike
{
  readonly gain = new FakeParam();
  readonly frequency = new FakeParam();
  readonly Q = new FakeParam();
  type = "";
  fftSize = 2048;
  buffer: AudioBufferLike | null = null;
  loop = false;
  onended: ((event: Event) => void) | null = null;
  readonly connections: AudioNodeLike[] = [];
  disconnected = false;
  started = 0;
  stopped = 0;
  /** What `getByteFrequencyData` writes, repeated across the array. */
  spectrum = 0;

  constructor(readonly kind: string) {
    this.gain.value = 1;
  }

  get frequencyBinCount(): number {
    return this.fftSize / 2;
  }

  connect(destination: AudioNodeLike): AudioNodeLike {
    this.connections.push(destination);
    return destination;
  }

  disconnect(): void {
    this.disconnected = true;
  }

  getByteFrequencyData(array: Uint8Array): void {
    array.fill(this.spectrum);
  }

  getChannelData(): Float32Array {
    return new Float32Array(0);
  }

  start(): void {
    this.started += 1;
  }

  stop(): void {
    this.stopped += 1;
  }

  /** The browser reports that a source has finished. */
  end(): void {
    this.onended?.(new Event("ended"));
  }
}

export class FakeAudioContext implements AudioContextLike {
  state = "suspended";
  currentTime = 0;
  sampleRate = 8000;
  readonly destination = new FakeNode("destination");
  resumeCalls = 0;
  suspendCalls = 0;
  closeCalls = 0;
  readonly sources: { element: AudioLike; node: FakeNode }[] = [];
  /** Every node made by a factory method, in creation order. */
  readonly nodes: FakeNode[] = [];
  readonly buffers: FakeBuffer[] = [];

  resume(): Promise<void> {
    this.resumeCalls += 1;
    this.state = "running";
    return Promise.resolve();
  }

  suspend(): Promise<void> {
    this.suspendCalls += 1;
    this.state = "suspended";
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    this.state = "closed";
    return Promise.resolve();
  }

  private make(kind: string): FakeNode {
    const node = new FakeNode(kind);
    this.nodes.push(node);
    return node;
  }

  nodesOf(kind: string): FakeNode[] {
    return this.nodes.filter((node) => node.kind === kind);
  }

  createMediaElementSource(element: AudioLike): FakeNode {
    if (this.sources.some((source) => source.element === element)) {
      throw new Error("InvalidStateError: element already has a source node");
    }
    const node = new FakeNode("media-source");
    this.sources.push({ element, node });
    return node;
  }

  createGain = () => this.make("gain");
  createAnalyser = () => this.make("analyser");
  createBiquadFilter = () => this.make("filter");
  createBufferSource = () => this.make("buffer-source");
  createOscillator = () => this.make("oscillator");
  createBuffer = (_channels: number, length: number, sampleRate: number) => {
    const buffer = new FakeBuffer(length, sampleRate);
    this.buffers.push(buffer);
    return buffer;
  };
}

/** The edges of the graph as `from -> to` strings, using node kinds. */
export function edges(ctx: FakeAudioContext): string[] {
  const all = [...ctx.nodes, ...ctx.sources.map((source) => source.node), ctx.destination];
  const label = (node: AudioNodeLike) => {
    const found = all.find((candidate) => candidate === node);
    return found ? found.kind : "?";
  };
  return all.flatMap((from) => from.connections.map((to) => `${from.kind} -> ${label(to)}`));
}

/** The track as `POST /tracks/resolve` returns it: a fresh, playable `playback`. */
export function fresh(track: Track, tag = "fresh"): Track {
  return {
    ...track,
    playback: {
      type: track.playback.type === "preview" ? "preview" : "stream",
      url: `https://cdn.test/${track.track_id}/${tag}.mp3`,
    },
  };
}

/** The harness clock, in milliseconds. Tests move `value` to age a resolved URL. */
export const HARNESS_START_TIME = 1_700_000_000_000;

/** The track with a `playback` that was resolved `ageMs` before `now`. */
export function resolvedAgo(track: Track, now: number, ageMs: number, tag = "batch"): Track {
  const base = fresh(track, tag);
  return { ...base, playback: { ...base.playback, resolvedAt: now - ageMs } };
}

export interface PlayerHarness {
  deps: PlayerDeps;
  /** The clock the engine reads for `playback.resolvedAt`. */
  clock: { value: number };
  /** The saved hiss preference, and every value saved. */
  hiss: { value: boolean; saved: boolean[] };
  /** Elements in creation order: the CORS element, then the plain one. */
  audios: FakeAudio[];
  contexts: FakeAudioContext[];
  createAudio: ReturnType<typeof vi.fn>;
  createAudioContext: ReturnType<typeof vi.fn>;
  resolve: ReturnType<typeof vi.fn<(ids: string[]) => Promise<Track[]>>>;
  readonly cors: FakeAudio;
  readonly plain: FakeAudio;
  readonly ctx: FakeAudioContext;
}

/** Fake browser objects. `resolve` returns a fresh version of each requested track by default. */
export function makeHarness(known: readonly Track[] = []): PlayerHarness {
  const audios: FakeAudio[] = [];
  const contexts: FakeAudioContext[] = [];
  const byId = new Map(known.map((track) => [track.track_id, track]));

  const createAudio = vi.fn(() => {
    const audio = new FakeAudio();
    audios.push(audio);
    return audio;
  });
  const createAudioContext = vi.fn(() => {
    const ctx = new FakeAudioContext();
    contexts.push(ctx);
    return ctx;
  });
  const resolve = vi.fn(async (ids: string[]) =>
    ids.flatMap((id) => {
      const track = byId.get(id);
      return track ? [fresh(track)] : [];
    }),
  );

  const hiss = { value: false, saved: [] as boolean[] };
  const clock = { value: HARNESS_START_TIME };
  return {
    clock,
    deps: {
      now: () => clock.value,
      createAudio,
      createAudioContext,
      resolveTracks: resolve,
      hiss: {
        load: () => hiss.value,
        save: (enabled: boolean) => {
          hiss.value = enabled;
          hiss.saved.push(enabled);
        },
      },
    },
    hiss,
    audios,
    contexts,
    createAudio,
    createAudioContext,
    resolve,
    get cors() {
      return audios[0];
    },
    get plain() {
      return audios[1];
    },
    get ctx() {
      return contexts[0];
    },
  };
}

/** Lets pending promise callbacks run. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}
