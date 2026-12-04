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
  SideId,
} from "./types";

/** While a scrub button is held, the position moves this far every `SCRUB_INTERVAL_MS`. */
export const SCRUB_STEP_SEC = 2;
export const SCRUB_INTERVAL_MS = 100;

/** Identifies one scrub, as returned by `startScrub`. */
export type ScrubToken = number;

const MAX_NOTICES = 5;

/** A paused or stopped player lets its AudioContext sleep after this long. */
export const PAUSE_SUSPEND_MS = 30_000;

/**
 * A `playback` URL resolved less than this long ago plays at once, inside the click. Deezer's
 * signed preview tokens last about 15 minutes, so 10 minutes leaves a margin. An older URL is
 * resolved again first (design.md "Player and Sharing").
 */
export const PLAYBACK_URL_MAX_AGE_MS = 10 * 60 * 1000;

interface SavedPosition {
  trackIndex: number;
  time: number;
  /** The track at `trackIndex` when the position was saved, to follow it when the side changes. */
  trackId: string | null;
}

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
 * click handler. Safari accepts `audio.play()` only inside the gesture, so when the track's URL
 * was resolved less than `PLAYBACK_URL_MAX_AGE_MS` ago (`playback.resolvedAt`), `play()` points
 * the element at it and calls `audio.play()` in the same call, with no `await` before it. An
 * older or unstamped URL is resolved first, so its `audio.play()` follows the request. Pausing
 * and resuming call `audio.play()` synchronously. Auto-advance follows the same rule.
 */
export class PlayerEngine {
  private readonly deps: PlayerDeps;
  private readonly listeners = new Set<() => void>();
  private snapshot: PlayerState;

  private sides: Record<SideId, readonly Track[]> = { A: [], B: [] };
  private side: SideId = "A";
  /** Where each side was left when the tape was flipped. */
  private positions: Record<SideId, SavedPosition> = {
    A: { trackIndex: 0, time: 0, trackId: null },
    B: { trackIndex: 0, time: 0, trackId: null },
  };
  /** Where Play starts in the track under the cursor while stopped (after a flip). */
  private cursorTime = 0;
  private status: PlayerStatus = "idle";
  private trackIndex = 0;
  /** The current track as resolved at play start, with its fresh `playback`. */
  private current: Track | null = null;
  private currentTime = 0;
  private effectsMode: EffectsMode | null = null;
  private scrubbing: ScrubDirection | null = null;
  /** Identifies the active scrub, so a late stop from an earlier one can be ignored. */
  private scrubId = 0;
  private notices: PlayerNotice[] = [];
  private noticeSeq = 0;
  /** Tracks skipped for failing to load or play. See `PlayerState.unavailableIds`. */
  private unavailable: readonly string[] = [];

  /** Measured `audio.duration` by `track_id`, once known. */
  private readonly lengths = new Map<string, number>();
  /** Tracks this engine resolved itself, with their stamped `playback`. In memory only. */
  private readonly resolved = new Map<string, Track>();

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
  /** `onTrackStarted` has been called for the current start. Reset by `startTrack`. */
  private startReported = false;
  /** One re-resolve per track, then the track is skipped. */
  private retried = false;
  /** The URL being loaded came from an earlier resolve, so it may have expired. */
  private urlFromCache = false;
  private pendingStart = 0;
  private url = "";
  private resumeTime = 0;
  private scrubTimer: ReturnType<typeof setInterval> | null = null;

  /** The tracks of the side that is on the deck. */
  private get queue(): readonly Track[] {
    return this.sides[this.side];
  }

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
   * Sets the tracks of both sides. The track that is playing is followed by `track_id`. If it
   * is gone, playback stops with a notice. The place saved for the side that is not on the deck
   * follows its track too, and goes back to the start if the track is gone.
   */
  setSides(sideA: readonly Track[], sideB: readonly Track[] = []): void {
    if (sideA === this.sides.A && sideB === this.sides.B) return;
    const currentId = this.queue[this.trackIndex]?.track_id;
    this.sides = { A: sideA, B: sideB };

    const other: SideId = this.side === "A" ? "B" : "A";
    const saved = this.positions[other];
    const savedIndex =
      saved.trackId === null ? -1 : this.sides[other].findIndex((t) => t.track_id === saved.trackId);
    this.positions[other] =
      savedIndex === -1
        ? { trackIndex: 0, time: 0, trackId: null }
        : { ...saved, trackIndex: savedIndex };

    const tracks = this.queue;
    if (this.side === "B" && tracks.length === 0) {
      // Side B was cleared while it was on the deck: go back to Side A where it was left.
      const wasActive = this.status !== "idle";
      this.stopPlayback();
      this.side = "A";
      this.restoreCursor("A");
      if (wasActive) this.pushNotice("Side B was cleared, so the tape is back on Side A.");
      this.publish();
      return;
    }

    const index = currentId === undefined ? -1 : tracks.findIndex((t) => t.track_id === currentId);
    if (index !== -1) {
      this.trackIndex = index;
    } else {
      const wasActive = this.status !== "idle";
      if (wasActive) this.stopPlayback();
      this.trackIndex = clamp(this.trackIndex, 0, Math.max(0, tracks.length - 1));
      this.current = null;
      this.currentTime = 0;
      this.cursorTime = 0;
      if (wasActive) this.pushNotice("The track that was playing is no longer on this side.");
    }
    this.publish();
  }

  /** Puts the cursor where `side` was left. */
  private restoreCursor(side: SideId): void {
    const { trackIndex, time } = this.positions[side];
    const length = this.sides[side].length;
    this.trackIndex = clamp(trackIndex, 0, Math.max(0, length - 1));
    this.current = null;
    this.currentTime = time;
    this.cursorTime = time;
  }

  /**
   * Turns the tape over. It pauses, clicks, switches side and, if it was playing, resumes at
   * the place where the other side was left (the start the first time). A stopped or paused
   * deck stays stopped on the other side. Without a Side B it does nothing.
   */
  flip(): void {
    if (this.sides.B.length === 0) return;
    const wasRunning = this.status === "playing" || this.status === "loading";
    this.positions[this.side] = {
      trackIndex: this.trackIndex,
      time: this.getCurrentTime(),
      trackId: this.queue[this.trackIndex]?.track_id ?? null,
    };

    this.stopPlayback();
    this.fx?.click("flip");
    this.side = this.side === "A" ? "B" : "A";
    this.notices = [];
    this.restoreCursor(this.side);

    if (wasRunning) {
      this.advanceFrom(this.trackIndex, this.cursorTime);
    } else {
      this.publish();
    }
  }

  /**
   * Side B was replaced by a new one (regenerated). Where it was left is forgotten, so the next
   * flip starts it from track 0. If Side B is on the deck, playback stops, the cursor goes back to
   * track 0 and a notice says so. Side A is never touched.
   */
  resetSideB(): void {
    this.positions.B = { trackIndex: 0, time: 0, trackId: null };
    if (this.side !== "B") return;
    this.stopPlayback();
    this.trackIndex = 0;
    this.current = null;
    this.currentTime = 0;
    this.cursorTime = 0;
    this.pushNotice("Side B was regenerated.");
    this.publish();
  }

  /**
   * Plays the track at `index` of `side` from its start. Call it from the click handler, like
   * `play()`: when that track's URL was resolved less than `PLAYBACK_URL_MAX_AGE_MS` ago the
   * element starts inside this call. If the other side is on the deck, the tape is flipped first,
   * and the side that was left keeps its place for the next flip. The current track of the deck,
   * if paused, resumes where it stopped, and if already running, nothing happens. A track that
   * cannot play is ignored.
   */
  playAt(side: SideId, index: number): void {
    const target = this.sides[side][index];
    if (!target || !isPlayable(target)) return;
    this.ensureContext();

    const running = this.status === "playing" || this.status === "loading";
    if (side === this.side) {
      if (index === this.trackIndex && running) return;
      if (index === this.trackIndex && this.status === "paused") {
        this.play();
        return;
      }
      if (!running) this.fx?.click("play");
    } else {
      this.positions[this.side] = {
        trackIndex: this.trackIndex,
        time: this.getCurrentTime(),
        trackId: this.queue[this.trackIndex]?.track_id ?? null,
      };
      this.stopPlayback();
      this.fx?.click("flip");
      this.side = side;
    }

    this.notices = [];
    this.startTrack(index, 0);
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
        // Normally a no-op: a paused track already started. It covers a track that loaded while
        // the browser blocked it, and the user has now pressed Play.
        if (this.status === "playing") this.noteStarted();
      } else {
        this.startTrack(this.trackIndex, this.resumeTime);
      }
      return;
    }

    this.notices = [];
    this.advanceFrom(this.trackIndex, this.cursorTime);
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

  /**
   * Starts moving the position by `SCRUB_STEP_SEC` every `SCRUB_INTERVAL_MS`, until `stopScrub`.
   * A scrub already running is stopped first. Returns a token for this scrub, or `null` when
   * nothing has loaded and no scrub started.
   */
  startScrub(direction: ScrubDirection): ScrubToken | null {
    if (this.stage !== "ready" || !this.active) return null;
    this.stopScrub();
    this.scrubId += 1;
    this.scrubbing = direction;
    this.fx?.click("scrub-start");
    this.fx?.startWhine(direction);
    this.applyDuck(true);
    this.scrubStep();
    this.scrubTimer = setInterval(() => this.scrubStep(), SCRUB_INTERVAL_MS);
    this.publish();
    return this.scrubId;
  }

  /**
   * Stops the scrub. With a `token` from `startScrub`, it stops only that scrub: a token that is no
   * longer the active one is ignored. Without a token it stops whichever scrub is running.
   */
  stopScrub(token?: ScrubToken): void {
    if (token !== undefined && (this.scrubbing === null || token !== this.scrubId)) return;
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

  /**
   * Starts the track at `index`. With a fresh URL, the element starts inside this call (and so
   * inside the click when Play called it). Otherwise the URL is resolved first.
   */
  private startTrack(index: number, startTime = 0): void {
    const queued = this.queue[index];
    if (!queued) return;

    this.token += 1;
    const token = this.token;
    this.stopScrub();
    this.releaseActive();
    this.retried = false;
    this.startReported = false;
    this.wantPlay = true;
    this.trackIndex = index;
    this.current = null;
    this.currentTime = startTime;
    this.cursorTime = 0;
    this.effectsMode = null;
    this.status = "loading";
    this.publish();

    const cached = this.freshTrack(queued);
    if (cached) {
      this.urlFromCache = true;
      this.loadUrl(cached, startTime, false);
      return;
    }
    this.urlFromCache = false;
    void this.resolveThenLoad(queued, index, startTime, token);
  }

  private async resolveThenLoad(
    queued: Track,
    index: number,
    startTime: number,
    token: number,
  ): Promise<void> {
    const fresh = await this.resolveFresh(queued.track_id);
    if (token !== this.token) return;
    if (!fresh) {
      this.skip(index, `Skipped “${queued.title}”: it couldn't be loaded.`);
      return;
    }
    this.loadUrl(fresh, startTime, false);
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  /**
   * The newest playable version of `queued` that was resolved less than
   * `PLAYBACK_URL_MAX_AGE_MS` ago: the queue's own track (from a batch resolve) or the one this
   * engine resolved at an earlier play. `null` when there is none, and also for a time in the
   * future, which a clock change can cause.
   */
  private freshTrack(queued: Track): Track | null {
    const now = this.now();
    let best: Track | null = null;
    for (const candidate of [queued, this.resolved.get(queued.track_id)]) {
      const at = candidate?.playback.resolvedAt;
      if (!candidate || at === undefined || !Number.isFinite(at) || !isPlayable(candidate)) continue;
      if (at > now || now - at >= PLAYBACK_URL_MAX_AGE_MS) continue;
      if (!best || at > (best.playback.resolvedAt as number)) best = candidate;
    }
    return best;
  }

  private async resolveFresh(trackId: string): Promise<Track | null> {
    try {
      const tracks = await this.deps.resolveTracks([trackId]);
      const found = tracks.find((candidate) => candidate.track_id === trackId);
      if (!found || !isPlayable(found)) return null;
      const track: Track = { ...found, playback: { ...found.playback, resolvedAt: this.now() } };
      this.resolved.set(trackId, track);
      return track;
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
    if (this.current && this.unavailable.includes(this.current.track_id)) {
      const id = this.current.track_id;
      this.unavailable = this.unavailable.filter((other) => other !== id);
    }
    this.rememberLength(element);
    if (this.pendingStart > 0) {
      element.currentTime = this.pendingStart;
      this.currentTime = this.pendingStart;
      this.pendingStart = 0;
    }
    if (this.wantPlay) this.status = "playing";
    this.publish();
    // `canplay` fires again after `recover()`, so `startReported` keeps this to once per start.
    if (this.status === "playing") this.noteStarted();
  }

  /** Tells `onTrackStarted` the current track started, once per `startTrack`. */
  private noteStarted(): void {
    if (this.startReported || !this.current) return;
    this.startReported = true;
    try {
      this.deps.onTrackStarted?.({
        track_id: this.current.track_id,
        side: this.side,
        index: this.trackIndex,
        isPreview: isPreviewTrack(this.current),
      });
    } catch {
      // A listener must not disturb playback.
    }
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
      // A URL that was already resolved before this Play may have expired: resolve it once more.
      if (this.urlFromCache && !this.retried) {
        void this.recover(queued, this.pendingStart, "synthetic");
        return;
      }
      this.skip(this.trackIndex, `Skipped “${queued.title}”: it couldn't be loaded.`);
      return;
    }

    if (this.stage === "ready") {
      void this.recover(queued, element.currentTime, this.effectsMode);
    }
  }

  /**
   * An error: resolve the URL again once and come back to `savedTime`. It runs for an error
   * after `canplay`, and for a load error on a URL that was not resolved at this Play.
   */
  private async recover(queued: Track, savedTime: number, mode: EffectsMode | null): Promise<void> {
    const index = this.trackIndex;
    if (this.retried) {
      this.skip(index, `Skipped “${queued.title}”: playback failed.`);
      return;
    }
    this.retried = true;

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
  private advanceFrom(from: number, startTime = 0): void {
    const found = this.findPlayable(from, 1);
    if (!found) {
      this.announceSkipped(
        this.queue.slice(Math.max(0, from)).filter((track) => !isPlayable(track)),
      );
      this.finishSide();
      return;
    }
    this.announceSkipped(found.skipped);
    this.startTrack(found.index, found.index === from ? startTime : 0);
  }

  private skip(index: number, reason: string): void {
    const skipped = this.queue[index];
    if (skipped && !this.unavailable.includes(skipped.track_id)) {
      this.unavailable = [...this.unavailable, skipped.track_id];
    }
    this.pushNotice(reason);
    this.advanceFrom(index + 1);
  }

  private finishSide(): void {
    this.fx?.click("stop");
    this.stopPlayback();
    this.trackIndex = 0;
    this.current = null;
    this.currentTime = 0;
    this.cursorTime = 0;
    this.publish();
  }

  private step(direction: 1 | -1): void {
    const found = this.findPlayable(this.trackIndex + direction, direction);
    if (!found) return;
    this.notices = [];
    this.announceSkipped(found.skipped);

    if (this.status === "playing" || this.status === "loading") {
      this.startTrack(found.index);
      return;
    }
    // Stopped or paused: move the cursor and wait for Play.
    this.stopPlayback();
    this.trackIndex = found.index;
    this.current = null;
    this.currentTime = 0;
    this.cursorTime = 0;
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

  /** Played and total playable time of the side on the deck, counting tracks that can play. */
  private sideTotals(currentTime: number): { elapsed: number; total: number } {
    let total = 0;
    let before = 0;
    this.queue.forEach((candidate, index) => {
      if (!isPlayable(candidate)) return;
      const length = playableLength(candidate, this.lengths.get(candidate.track_id));
      total += length;
      if (index < this.trackIndex) before += length;
    });
    const queued = this.queue[this.trackIndex];
    return { elapsed: before + (queued && isPlayable(queued) ? currentTime : 0), total };
  }

  /** Played and total time of the side on the deck, at the live position (for animation loops). */
  getSideProgress(): { elapsed: number; total: number } {
    return this.sideTotals(this.getCurrentTime());
  }

  private buildState(): PlayerState {
    const queued = this.queue[this.trackIndex] ?? null;
    const track = this.current && queued && this.current.track_id === queued.track_id ? this.current : queued;

    const { elapsed, total } = this.sideTotals(this.currentTime);
    return {
      status: this.status,
      trackIndex: this.trackIndex,
      queueLength: this.queue.length,
      track,
      isPreview: track ? isPreviewTrack(track) : false,
      currentTime: this.currentTime,
      playableLength: track ? playableLength(track, this.lengths.get(track.track_id)) : 0,
      sideElapsed: elapsed,
      sideLength: total,
      side: this.side,
      hasSideB: this.sides.B.length > 0,
      effectsMode: this.effectsMode,
      scrubbing: this.scrubbing,
      hiss: this.hissPref,
      notices: this.notices,
      unavailableIds: this.unavailable,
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
