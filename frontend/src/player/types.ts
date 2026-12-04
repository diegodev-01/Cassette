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
  /** 0 to 1. Used to duck music that does not go through Web Audio. */
  volume: number;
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

export interface AudioParamLike {
  value: number;
  setTargetAtTime(target: number, startTime: number, timeConstant: number): unknown;
}

export interface GainNodeLike extends AudioNodeLike {
  readonly gain: AudioParamLike;
}

export interface AnalyserNodeLike extends AudioNodeLike {
  fftSize: number;
  readonly frequencyBinCount: number;
  getByteFrequencyData(array: Uint8Array): void;
}

export interface BiquadFilterNodeLike extends AudioNodeLike {
  type: string;
  readonly frequency: AudioParamLike;
  readonly Q: AudioParamLike;
}

export interface AudioBufferLike {
  getChannelData(channel: number): Float32Array;
}

export interface BufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  loop: boolean;
  onended: ((event: Event) => void) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

export interface OscillatorNodeLike extends AudioNodeLike {
  type: string;
  readonly frequency: AudioParamLike;
  onended: ((event: Event) => void) | null;
  start(when?: number): void;
  stop(when?: number): void;
}

/** The part of `AudioContext` the engine and the effects use. */
export interface AudioContextLike {
  readonly state: string;
  readonly currentTime: number;
  readonly sampleRate: number;
  readonly destination: AudioNodeLike;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
  createMediaElementSource(element: AudioLike): AudioNodeLike;
  createGain(): GainNodeLike;
  createAnalyser(): AnalyserNodeLike;
  createBiquadFilter(): BiquadFilterNodeLike;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBufferLike;
  createBufferSource(): BufferSourceNodeLike;
  createOscillator(): OscillatorNodeLike;
}

/** Where the "analog hiss" preference is kept. It holds one boolean, no user data. */
export interface HissStorage {
  load(): boolean;
  save(enabled: boolean): void;
}

/** A track that has really started to play. */
export interface TrackStartedInfo {
  track_id: string;
  /** The side the track is on. */
  side: SideId;
  /** Index of the track on that side. */
  index: number;
  /** True when the track plays only a short preview. */
  isPreview: boolean;
}

export interface PlayerDeps {
  /** Called twice: one element for CORS playback and one for the non-CORS fallback. */
  createAudio: () => AudioLike;
  createAudioContext: () => AudioContextLike;
  /** `POST /tracks/resolve` for the given IDs. */
  resolveTracks: (ids: string[]) => Promise<Track[]>;
  /** The saved hiss preference. Without it the preference is off and is not saved. */
  hiss?: HissStorage;
  /** The clock for `playback.resolvedAt`, in milliseconds. Defaults to `Date.now`. Tests pass their own. */
  now?: () => number;
  /**
   * Called once each time a track starts to play: Play from stopped, a row Play, the next track
   * after one ends, and next or previous while playing. It is not called when Play resumes a
   * paused track, when the URL is re-resolved after an error, or when the track fails to load.
   * A throw is ignored, so a listener cannot disturb playback.
   */
  onTrackStarted?: (info: TrackStartedInfo) => void;
}

export type PlayerStatus = "idle" | "loading" | "playing" | "paused";

/**
 * `cors`: the music goes through Web Audio, so effects and the analyser can use it.
 * `synthetic`: the element plays directly, and only locally generated effects use the context.
 */
export type EffectsMode = "cors" | "synthetic";

export type SideId = "A" | "B";

export type ScrubDirection = "rewind" | "forward";

export interface PlayerNotice {
  id: number;
  text: string;
}

export interface PlayerState {
  status: PlayerStatus;
  /** The side on the deck. */
  side: SideId;
  hasSideB: boolean;
  /** Index of the current track on the side on the deck. */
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
  /** The user wants analog hiss while playing. Off by default. */
  hiss: boolean;
  /** A playable track exists before or after the current one. */
  canPrevious: boolean;
  canNext: boolean;
  /** Skip and error notices of the current run, oldest first. */
  notices: readonly PlayerNotice[];
  /**
   * `track_id`s of tracks that were skipped because they failed to load or play, on either side.
   * A track leaves the list when it loads. It lives in memory and is not saved.
   */
  unavailableIds: readonly string[];
}
