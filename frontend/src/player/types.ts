import type { Track } from "../types/track";

/** Events the engine listens to on an audio element. */
export type AudioEventName =
  | "canplay"
  | "durationchange"
  | "ended"
  | "error"
  | "pause"
  | "timeupdate";

/**
 * The part of `HTMLAudioElement` the engine uses. A real element satisfies it, and tests pass a
 * fake.
 */
export interface AudioLike {
  src: string;
  crossOrigin: string | null;
  preload: string;
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  removeAttribute(name: string): void;
  addEventListener(type: AudioEventName, listener: () => void): void;
  removeEventListener(type: AudioEventName, listener: () => void): void;
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike): unknown;
  disconnect(): void;
}

/** The part of `AudioContext` the engine uses. */
export interface AudioContextLike {
  readonly state: string;
  readonly destination: AudioNodeLike;
  resume(): Promise<void>;
  close(): Promise<void>;
  createMediaElementSource(element: AudioLike): AudioNodeLike;
}

export interface PlayerDeps {
  /** Called twice: one element for CORS playback and one for the non-CORS fallback. */
  createAudio: () => AudioLike;
  createAudioContext: () => AudioContextLike;
  /** `POST /tracks/resolve` for the given IDs. */
  resolveTracks: (ids: string[]) => Promise<Track[]>;
}

export type PlayerStatus = "idle" | "loading" | "playing" | "paused";

/**
 * `cors`: the music goes through Web Audio, so effects and the analyser can use it.
 * `synthetic`: the element plays directly, and only locally generated effects use the context.
 */
export type EffectsMode = "cors" | "synthetic";

export type ScrubDirection = "rewind" | "forward";

export interface PlayerNotice {
  id: number;
  text: string;
}

export interface PlayerState {
  status: PlayerStatus;
  /** Index of the current track in the queue. */
  trackIndex: number;
  queueLength: number;
  /** The current track. After a load it carries the fresh `playback`. `null` for an empty queue. */
  track: Track | null;
  /** True when the current track plays only a short preview. */
  isPreview: boolean;
  /** Seconds into the current track. */
  currentTime: number;
  /** Playable length of the current track in seconds. */
  playableLength: number;
  /** Seconds played on this side, counting only playable lengths of tracks that can play. */
  sideElapsed: number;
  /** Total playable length of this side. */
  sideLength: number;
  /** `null` until a track has loaded. */
  effectsMode: EffectsMode | null;
  scrubbing: ScrubDirection | null;
  /** A playable track exists before or after the current one. */
  canPrevious: boolean;
  canNext: boolean;
  /** Skip and error notices of the current run, oldest first. */
  notices: readonly PlayerNotice[];
}
