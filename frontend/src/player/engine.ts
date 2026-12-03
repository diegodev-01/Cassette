import { isPlayable } from "../domain/trackMeta";
import type { Track } from "../types/track";
import { DUCK_LEVEL, TapeEffects, type ClickKind } from "./effects";
import { isPreviewTrack, playableLength } from "./length";
import type {
  AudioContextLike,
  AudioEventName,
  AudioLike,
  AudioNodeLike,
  EffectsMode,
  PlayerDeps,
  PlayerNotice,
  PlayerState,
  PlayerStatus,
  ScrubDirection,
} from "./types";

/** While a scrub button is held, the position moves this far every `SCRUB_INTERVAL_MS`. */
export const SCRUB_STEP_SEC = 2;
export const SCRUB_INTERVAL_MS = 100;

const MAX_NOTICES = 5;

/** A paused or stopped player lets its AudioContext sleep after this long. */
export const PAUSE_SUSPEND_MS = 30_000;

/** Where the track being loaded stands. */
type Stage = "none" | "cors-loading" | "plain-loading" | "ready";

const EVENTS: readonly AudioEventName[] = [
  "canplay",
  "durationchange",
  "ended",
  "error",
  "pause",
  "timeupdate",
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function isNotAllowed(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as Error).name === "NotAllowedError";
}

/**
 * Plays the tracks of one side. It has no React in it: the UI reads `getState()` through
 * `subscribe`, and the browser objects come from `PlayerDeps`, so tests pass fakes.
 *
 * Element strategy. The engine owns two long-lived elements:
 * - `cors`, with `crossOrigin = "anonymous"`. Its `MediaElementAudioSourceNode` is created once,
 *   after the first `canplay`, because an element can be bound to a source node only once. The
 *   element is reused for every later CORS track, so it keeps its permission to play without a
 *   new gesture (auto-advance on `ended`, re-resolve after an error).
 * - `plain`, with no `crossOrigin`. It is the fallback when the CORS load fails before
 *   `canplay`, and it never gets a source node (a source node on a non-CORS element outputs
 *   silence). The effects mode is then `synthetic`.
 *
 * The AudioContext is created or resumed only inside `play()`, which the UI calls from the Play
 * click handler. `play()` for a new track still waits for the fresh `playback` URL from
 * `POST /tracks/resolve`, so its `audio.play()` call comes after that request, not in the click
 * itself. Pausing and resuming call `audio.play()` synchronously.
 */
export class PlayerEngine {
  private readonly deps: PlayerDeps;
  private readonly listeners = new Set<() => void>();
  private snapshot: PlayerState;

  private queue: readonly Track[] = [];
  private status: PlayerStatus = "idle";
  private trackIndex = 0;
  /** The current track as resolved at play start, with its fresh `playback`. */
  private current: Track | null = null;
  private currentTime = 0;
  private effectsMode: EffectsMode | null = null;
  private scrubbing: ScrubDirection | null = null;
  private notices: PlayerNotice[] = [];
  private noticeSeq = 0;

  /** Measured `audio.duration` by `track_id`, once known. */
  private readonly lengths = new Map<string, number>();

  private cors: AudioLike | null = null;
  private plain: AudioLike | null = null;
  private ctx: AudioContextLike | null = null;
  private ctxFailed = false;
  private fx: TapeEffects | null = null;
  private source: AudioNodeLike | null = null;
  private hissPref: boolean;
  private suspendTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly removers: (() => void)[] = [];

  private active: AudioLike | null = null;
  private stage: Stage = "none";
  /** Incremented to cancel the load or request in flight. */
  private token = 0;
  private wantPlay = false;
  /** One re-resolve per track, then the track is skipped. */
  private retried = false;
  private pendingStart = 0;
  private url = "";
  private resumeTime = 0;
  private scrubTimer: ReturnType<typeof setInterval> | null = null;

  constructor(deps: PlayerDeps) {
    this.deps = deps;
    this.hissPref = deps.hiss?.load() ?? false;
    this.snapshot = this.buildState();
  }

  // ---- store (for useSyncExternalStore) ----

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getState = (): PlayerState => this.snapshot;

  /** The live position, for animation loops that must not go through React state. */
  getCurrentTime(): number {
    return this.active && this.stage === "ready" ? this.active.currentTime : this.currentTime;
  }

  // ---- queue ----

  /**
   * Sets the tracks to play, in order. The current track is followed by `track_id`. If it is
   * gone, playback stops with a notice.
   */
  setQueue(tracks: readonly Track[]): void {
    if (tracks === this.queue) return;
    const currentId = this.queue[this.trackIndex]?.track_id;
    this.queue = tracks;

    const index = currentId === undefined ? -1 : tracks.findIndex((t) => t.track_id === currentId);
    if (index !== -1) {
      this.trackIndex = index;
    } else {
      const wasActive = this.status !== "idle";
      if (wasActive) this.stopPlayback();
      this.trackIndex = clamp(this.trackIndex, 0, Math.max(0, tracks.length - 1));
      this.current = null;
      this.currentTime = 0;
      if (wasActive) this.pushNotice("The track that was playing is no longer on this side.");
    }
    this.publish();
  }

  // ---- transport ----

  /** Call from the Play click handler. Creates or resumes the AudioContext in that gesture. */
  play(): void {
    this.ensureContext();
    if (this.queue.length === 0) return;
    if (this.status === "playing" || this.status === "loading") return;

    this.fx?.click("play");
    this.wantPlay = true;
    if (this.status === "paused") {
      if (this.active) {
        this.status = this.stage === "ready" ? "playing" : "loading";
        this.playElement(this.active);
        this.publish();
      } else {
        void this.startTrack(this.trackIndex, this.resumeTime);
      }
      return;
    }

    this.notices = [];
    this.advanceFrom(this.trackIndex);
  }

  pause(): void {
    if (this.status !== "playing" && this.status !== "loading") return;
    this.wantPlay = false;
    this.stopScrub();
    this.fx?.click("stop");
    if (this.active) {
      this.active.pause();
    } else {
      // Still resolving the URL: cancel, and start again from here on Play.
      this.token += 1;
      this.resumeTime = this.currentTime;
    }
    this.status = "paused";
    this.publish();
  }

  next(): void {
    this.step(1);
  }

  previous(): void {
    this.step(-1);
  }

  /** Starts moving the position by `SCRUB_STEP_SEC` every `SCRUB_INTERVAL_MS`, until `stopScrub`. */
  startScrub(direction: ScrubDirection): void {
    if (this.stage !== "ready" || !this.active) return;
    this.stopScrub();
    this.scrubbing = direction;
    this.fx?.click("scrub-start");
    this.fx?.startWhine(direction);
    this.applyDuck(true);
    this.scrubStep();
    this.scrubTimer = setInterval(() => this.scrubStep(), SCRUB_INTERVAL_MS);
    this.publish();
  }

  stopScrub(): void {
    if (this.scrubTimer !== null) clearInterval(this.scrubTimer);
    this.scrubTimer = null;
    if (this.scrubbing === null) return;
    this.scrubbing = null;
    this.fx?.stopWhine();
    this.fx?.click("scrub-end");
    this.applyDuck(false);
    this.publish();
  }

  /** Plays a mechanical click, for example when the tape is flipped. */
  playClick(kind: ClickKind): void {
    this.fx?.click(kind);
  }

  /** Turns the analog hiss on or off and remembers the choice. */
  setHiss(enabled: boolean): void {
    if (enabled === this.hissPref) return;
    this.hissPref = enabled;
    this.deps.hiss?.save(enabled);
    this.publish();
  }

  /**
   * Fills `target` with frequency data for the visual EQ. In CORS mode it comes from the music.
   * Otherwise it comes from the hiss while the hiss is on. `false` means there is no signal to
   * read, and the caller animates from a clock.
   */
  getSpectrum(target: Uint8Array): boolean {
    if (!this.fx) return false;
    if (this.effectsMode === "cors") {
      this.fx.readMusic(target);
      return true;
    }
    return this.fx.readHiss(target);
  }

  /** Lets the AudioContext sleep (the page is being left, or the player has been idle). */
  suspendContext(): void {
    if (this.ctx && this.ctx.state === "running") {
      void Promise.resolve(this.ctx.suspend()).catch(() => undefined);
    }
  }

  /** Wakes the AudioContext, for a page that comes back while a track is playing. */
  resumeContext(): void {
    if (this.ctx && this.ctx.state !== "running" && this.ctx.state !== "closed") {
      void Promise.resolve(this.ctx.resume()).catch(() => undefined);
    }
  }

  /** Releases timers, elements and the AudioContext. The engine can be used again afterwards. */
  dispose(): void {
    this.stopPlayback();
    for (const remove of this.removers.splice(0)) remove();
    for (const element of [this.cors, this.plain]) if (element) this.detach(element);
    this.cors = null;
    this.plain = null;
    this.source = null;
    this.fx?.dispose();
    this.fx = null;
    if (this.suspendTimer !== null) clearTimeout(this.suspendTimer);
    this.suspendTimer = null;
    const ctx = this.ctx;
    this.ctx = null;
    this.ctxFailed = false;
    if (ctx) void Promise.resolve(ctx.close()).catch(() => undefined);
    this.publish();
  }

  // ---- loading ----

  private ensureContext(): void {
    if (this.ctx === null && !this.ctxFailed) {
      try {
        this.ctx = this.deps.createAudioContext();
      } catch {
        this.ctxFailed = true;
      }
      if (this.ctx) {
        try {
          this.fx = new TapeEffects(this.ctx);
        } catch {
          this.fx = null;
        }
      }
    }
    if (this.ctx && this.ctx.state !== "running") {
      void Promise.resolve(this.ctx.resume()).catch(() => undefined);
    }
  }

  private ensureElements(): void {
    if (this.cors && this.plain) return;
    this.cors = this.deps.createAudio();
    this.cors.crossOrigin = "anonymous";
    this.plain = this.deps.createAudio();
    for (const element of [this.cors, this.plain]) {
      element.preload = "auto";
      for (const type of EVENTS) {
        const listener = () => this.handleEvent(element, type);
        element.addEventListener(type, listener);
        this.removers.push(() => element.removeEventListener(type, listener));
      }
    }
  }

  private detach(element: AudioLike): void {
    try {
      element.pause();
      element.volume = 1;
      element.removeAttribute("src");
      element.load();
    } catch {
      // A broken element has nothing left to release.
    }
  }

  private releaseActive(): void {
    if (this.active) this.detach(this.active);
    this.active = null;
    this.stage = "none";
  }

  /** Stops everything and cancels pending work. Keeps the queue and the cursor. */
  private stopPlayback(): void {
    this.token += 1;
    this.stopScrub();
    this.releaseActive();
    this.wantPlay = false;
    this.status = "idle";
    this.effectsMode = null;
  }

  private async startTrack(index: number, startTime = 0): Promise<void> {
    const queued = this.queue[index];
    if (!queued) return;

    this.token += 1;
    const token = this.token;
    this.stopScrub();
    this.releaseActive();
    this.retried = false;
    this.wantPlay = true;
    this.trackIndex = index;
    this.current = null;
    this.currentTime = startTime;
    this.effectsMode = null;
    this.status = "loading";
    this.publish();

    const fresh = await this.resolveFresh(queued.track_id);
    if (token !== this.token) return;
    if (!fresh) {
      this.skip(index, `Skipped “${queued.title}”: it couldn't be loaded.`);
      return;
    }
    this.loadUrl(fresh, startTime, false);
  }

  private async resolveFresh(trackId: string): Promise<Track | null> {
    try {
      const tracks = await this.deps.resolveTracks([trackId]);
      const track = tracks.find((candidate) => candidate.track_id === trackId);
      return track && isPlayable(track) ? track : null;
    } catch {
      return null;
    }
  }

  /** Points an element at the fresh URL: CORS first, unless `preferSynthetic`. */
  private loadUrl(fresh: Track, startTime: number, preferSynthetic: boolean): void {
    this.ensureElements();
    const useCors = this.ctx !== null && !preferSynthetic;
    const element = (useCors ? this.cors : this.plain) as AudioLike;

    this.current = fresh;
    this.active = element;
    this.stage = useCors ? "cors-loading" : "plain-loading";
    this.pendingStart = startTime;
    this.url = fresh.playback.url ?? "";
    this.effectsMode = useCors ? null : "synthetic";

    element.src = this.url;
    if (this.wantPlay) this.playElement(element);
    this.publish();
  }

  private playElement(element: AudioLike): void {
    const token = this.token;
    let result: Promise<void>;
    try {
      result = Promise.resolve(element.play());
    } catch (error) {
      result = Promise.reject(error);
    }
    result.catch((error: unknown) => {
      // Load failures arrive as `error` events. Only a refusal to start needs handling here.
      if (token !== this.token || element !== this.active || !isNotAllowed(error)) return;
      this.wantPlay = false;
      this.status = "paused";
      this.pushNotice("Your browser blocked playback. Press Play to start.");
      this.publish();
    });
  }

  // ---- element events ----

  private handleEvent(element: AudioLike, type: AudioEventName): void {
    if (element !== this.active) return;
    switch (type) {
      case "canplay":
        this.onCanPlay(element);
        break;
      case "durationchange":
        this.rememberLength(element);
        this.publish();
        break;
      case "timeupdate":
        if (this.stage === "ready") {
          this.currentTime = element.currentTime;
          this.publish();
        }
        break;
      case "ended":
        if (this.stage === "ready") this.advanceFrom(this.trackIndex + 1);
        break;
      case "pause":
        // Paused from outside (headphones unplugged, media keys). Our own pauses are in sync.
        if (this.status === "playing" && this.stage === "ready" && element.paused && !element.ended) {
          this.wantPlay = false;
          this.status = "paused";
          this.publish();
        }
        break;
      case "error":
        this.onError(element);
        break;
    }
  }

  private onCanPlay(element: AudioLike): void {
    if (this.stage !== "cors-loading" && this.stage !== "plain-loading") return;

    if (this.stage === "cors-loading") {
      // Only now is the element known to be CORS-readable, so only now does it get a source node.
      this.effectsMode = this.connectSource(element) ? "cors" : "synthetic";
    } else {
      this.effectsMode = "synthetic";
    }
    this.stage = "ready";
    this.rememberLength(element);
    if (this.pendingStart > 0) {
      element.currentTime = this.pendingStart;
      this.currentTime = this.pendingStart;
      this.pendingStart = 0;
    }
    if (this.wantPlay) this.status = "playing";
    this.publish();
  }

  private connectSource(element: AudioLike): boolean {
    if (!this.ctx) return false;
    try {
      if (!this.source) {
        const source = this.ctx.createMediaElementSource(element);
        if (this.fx) this.fx.connectMusic(source);
        else source.connect(this.ctx.destination);
        this.source = source;
      }
      return true;
    } catch {
      return false;
    }
  }

  private rememberLength(element: AudioLike): void {
    const { duration } = element;
    if (this.current && Number.isFinite(duration) && duration > 0) {
      this.lengths.set(this.current.track_id, duration);
    }
  }

  private onError(element: AudioLike): void {
    const queued = this.queue[this.trackIndex];
    if (!queued) return;

    if (this.stage === "cors-loading") {
      // The CORS load failed: retry once without `crossOrigin`, and without effects on the music.
      this.detach(element);
      const plain = this.plain as AudioLike;
      this.active = plain;
      this.stage = "plain-loading";
      this.effectsMode = "synthetic";
      plain.src = this.url;
      if (this.wantPlay) this.playElement(plain);
      this.publish();
      return;
    }

    if (this.stage === "plain-loading") {
      this.skip(this.trackIndex, `Skipped “${queued.title}”: it couldn't be loaded.`);
      return;
    }

    if (this.stage === "ready") void this.recover(queued);
  }

  /** An error after `canplay`: resolve the URL again once and come back to the same second. */
  private async recover(queued: Track): Promise<void> {
    const index = this.trackIndex;
    if (this.retried) {
      this.skip(index, `Skipped “${queued.title}”: playback failed.`);
      return;
    }
    this.retried = true;

    const savedTime = (this.active as AudioLike).currentTime;
    const mode = this.effectsMode;
    this.token += 1;
    const token = this.token;
    this.stopScrub();
    this.releaseActive();
    this.currentTime = savedTime;
    this.status = "loading";
    this.publish();

    const fresh = await this.resolveFresh(queued.track_id);
    if (token !== this.token) return;
    if (!fresh) {
      this.skip(index, `Skipped “${queued.title}”: playback failed.`);
      return;
    }
    this.loadUrl(fresh, savedTime, mode === "synthetic");
  }

  // ---- moving between tracks ----

  /** The first track from `from` that can play, going `step` at a time, and the ones passed over. */
  private findPlayable(from: number, step: 1 | -1): { index: number; skipped: Track[] } | null {
    const skipped: Track[] = [];
    for (let i = from; i >= 0 && i < this.queue.length; i += step) {
      const track = this.queue[i];
      if (isPlayable(track)) return { index: i, skipped };
      skipped.push(track);
    }
    return null;
  }

  private announceSkipped(tracks: readonly Track[]): void {
    for (const track of tracks) this.pushNotice(`Skipped “${track.title}”: it's unavailable.`);
  }

  /** Plays the first playable track from `from` onward, or ends the side. */
  private advanceFrom(from: number): void {
    const found = this.findPlayable(from, 1);
    if (!found) {
      this.announceSkipped(
        this.queue.slice(Math.max(0, from)).filter((track) => !isPlayable(track)),
      );
      this.finishSide();
      return;
    }
    this.announceSkipped(found.skipped);
    void this.startTrack(found.index);
  }

  private skip(index: number, reason: string): void {
    this.pushNotice(reason);
    this.advanceFrom(index + 1);
  }

  private finishSide(): void {
    this.fx?.click("stop");
    this.stopPlayback();
    this.trackIndex = 0;
    this.current = null;
    this.currentTime = 0;
    this.publish();
  }

  private step(direction: 1 | -1): void {
    const found = this.findPlayable(this.trackIndex + direction, direction);
    if (!found) return;
    this.notices = [];
    this.announceSkipped(found.skipped);

    if (this.status === "playing" || this.status === "loading") {
      void this.startTrack(found.index);
      return;
    }
    // Stopped or paused: move the cursor and wait for Play.
    this.stopPlayback();
    this.trackIndex = found.index;
    this.current = null;
    this.currentTime = 0;
    this.publish();
  }

  private scrubStep(): void {
    const element = this.active;
    if (!element || this.stage !== "ready" || !this.scrubbing) {
      this.stopScrub();
      return;
    }
    const length = this.lengthOf(this.current ?? this.queue[this.trackIndex], element);
    const delta = this.scrubbing === "forward" ? SCRUB_STEP_SEC : -SCRUB_STEP_SEC;
    const next = clamp(element.currentTime + delta, 0, length);
    element.currentTime = next;
    this.currentTime = next;
    this.publish();
  }

  // ---- state ----

  /** Playable length of `track`, using the element's `duration` when it is the one playing. */
  private lengthOf(track: Track, element: AudioLike): number {
    const known = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : undefined;
    return playableLength(track, known ?? this.lengths.get(track.track_id));
  }

  private pushNotice(text: string): void {
    this.noticeSeq += 1;
    this.notices = [...this.notices, { id: this.noticeSeq, text }].slice(-MAX_NOTICES);
  }

  private buildState(): PlayerState {
    const queued = this.queue[this.trackIndex] ?? null;
    const track = this.current && queued && this.current.track_id === queued.track_id ? this.current : queued;

    let sideLength = 0;
    let before = 0;
    this.queue.forEach((candidate, index) => {
      if (!isPlayable(candidate)) return;
      const length = playableLength(candidate, this.lengths.get(candidate.track_id));
      sideLength += length;
      if (index < this.trackIndex) before += length;
    });

    return {
      status: this.status,
      trackIndex: this.trackIndex,
      queueLength: this.queue.length,
      track,
      isPreview: track ? isPreviewTrack(track) : false,
      currentTime: this.currentTime,
      playableLength: track ? playableLength(track, this.lengths.get(track.track_id)) : 0,
      sideElapsed: before + (queued && isPlayable(queued) ? this.currentTime : 0),
      sideLength,
      effectsMode: this.effectsMode,
      scrubbing: this.scrubbing,
      hiss: this.hissPref,
      notices: this.notices,
      canPrevious: this.findPlayable(this.trackIndex - 1, -1) !== null,
      canNext: this.findPlayable(this.trackIndex + 1, 1) !== null,
    };
  }

  private applyDuck(on: boolean): void {
    this.fx?.duck(on);
    // Music that plays straight from the element is not in the graph, so lower its volume.
    if (this.effectsMode === "synthetic" && this.active) this.active.volume = on ? DUCK_LEVEL : 1;
  }

  /** Brings the hiss and the AudioContext in line with the player state. */
  private syncEffects(): void {
    this.fx?.setHiss(this.hissPref && this.status === "playing");

    const resting = this.status === "paused" || this.status === "idle";
    if (resting && this.suspendTimer === null && this.ctx) {
      this.suspendTimer = setTimeout(() => {
        this.suspendTimer = null;
        this.suspendContext();
      }, PAUSE_SUSPEND_MS);
    } else if (!resting && this.suspendTimer !== null) {
      clearTimeout(this.suspendTimer);
      this.suspendTimer = null;
    }
  }

  private publish(): void {
    this.syncEffects();
    this.snapshot = this.buildState();
    for (const listener of [...this.listeners]) listener();
  }
}
