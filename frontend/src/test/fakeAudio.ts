import { vi } from "vitest";
import type {
  AudioContextLike,
  AudioEventName,
  AudioLike,
  AudioNodeLike,
  PlayerDeps,
} from "../player/types";
import type { Track } from "../types/track";

/** An audio element that does nothing by itself. Tests fire its events. */
export class FakeAudio implements AudioLike {
  src = "";
  crossOrigin: string | null = null;
  preload = "";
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

export class FakeNode implements AudioNodeLike {
  readonly connections: AudioNodeLike[] = [];
  disconnected = false;
  connect(destination: AudioNodeLike): AudioNodeLike {
    this.connections.push(destination);
    return destination;
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

export class FakeAudioContext implements AudioContextLike {
  state = "suspended";
  readonly destination = new FakeNode();
  resumeCalls = 0;
  closeCalls = 0;
  readonly sources: { element: AudioLike; node: FakeNode }[] = [];

  resume(): Promise<void> {
    this.resumeCalls += 1;
    this.state = "running";
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    this.state = "closed";
    return Promise.resolve();
  }

  createMediaElementSource(element: AudioLike): FakeNode {
    if (this.sources.some((source) => source.element === element)) {
      throw new Error("InvalidStateError: element already has a source node");
    }
    const node = new FakeNode();
    this.sources.push({ element, node });
    return node;
  }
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

export interface PlayerHarness {
  deps: PlayerDeps;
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

  return {
    deps: { createAudio, createAudioContext, resolveTracks: resolve },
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
