import type { TapeFormat } from "../domain/tape";
import type { PlayerState, SideId } from "../player/types";
import { formatClock } from "./format";

export type DeckStatus = "PLAY" | "PAUSE" | "FF" | "REW" | "STOP" | "OFFLINE";

/** What the VFD of the deck shows. All of it is plain ASCII. */
export interface DeckReadout {
  side: SideId;
  /** Two digits, or `--` when the side has no track. */
  track: string;
  /** `mm:ss` into the current track. */
  elapsed: string;
  /** `-mm:ss` left in the current track. */
  remaining: string;
  /** `C-60`, `C-90`, or `---` when the format is not known. */
  format: string;
  status: DeckStatus;
}

/** What is on the deck besides the numbers: the track, and the time on the side. */
export interface DeckInfo {
  /** Empty when the side has no track. */
  title: string;
  artist: string;
  /** The source badge, such as `via Deezer`. */
  badge: string;
  /** The track plays only a short preview. */
  preview: boolean;
  /** Tracks on the side on the deck. */
  trackCount: number;
  /** `mm:ss` played on the side. */
  sideElapsed: string;
  /** `-mm:ss` left on the side. */
  sideRemaining: string;
}

/** Plain-words names of the statuses, for the text alternative of the display. */
export const STATUS_WORDS: Record<DeckStatus, string> = {
  PLAY: "playing",
  PAUSE: "paused",
  FF: "fast-forwarding",
  REW: "rewinding",
  STOP: "stopped",
  OFFLINE: "offline, playback unavailable",
};

/**
 * The status the deck shows. A scrub (fast-forward or rewind) wins over play and pause. Offline
 * only shows while nothing is running, because playback cannot start without a connection.
 */
export function deckStatus(state: Pick<PlayerState, "status" | "scrubbing">, online: boolean): DeckStatus {
  if (state.scrubbing === "forward") return "FF";
  if (state.scrubbing === "rewind") return "REW";
  if (state.status === "playing" || state.status === "loading") return "PLAY";
  if (!online) return "OFFLINE";
  if (state.status === "paused") return "PAUSE";
  return "STOP";
}

const pad2 = (value: number): string => String(Math.max(0, value)).padStart(2, "0");

export function deckReadout(state: PlayerState, format: TapeFormat | undefined, online: boolean): DeckReadout {
  const hasTrack = state.track !== null;
  const left = Math.max(0, state.playableLength - state.currentTime);
  return {
    side: state.side,
    track: hasTrack ? pad2(state.trackIndex + 1) : "--",
    elapsed: formatClock(hasTrack ? state.currentTime : 0),
    remaining: `-${formatClock(hasTrack ? left : 0)}`,
    format: format ?? "---",
    status: deckStatus(state, online),
  };
}

export function deckInfo(state: PlayerState): DeckInfo {
  const left = Math.max(0, state.sideLength - state.sideElapsed);
  return {
    title: state.track?.title ?? "",
    artist: state.track?.artist ?? "",
    badge: state.track?.source_badge ?? "",
    preview: state.isPreview,
    trackCount: state.queueLength,
    sideElapsed: formatClock(Math.min(state.sideElapsed, state.sideLength)),
    sideRemaining: `-${formatClock(left)}`,
  };
}

/**
 * The display as one plain sentence, for the `sr-only` text next to it. It is not a live region,
 * so a change of the time every second is never announced. With `info` it also says which track
 * is on the deck (the full title and artist, which the glass may cut short) and the side time.
 */
export function deckSummary(readout: DeckReadout, info?: DeckInfo): string {
  const track = readout.track === "--" ? "no track" : `track ${Number(readout.track)}`;
  const format = readout.format === "---" ? "" : `, ${readout.format}`;
  const base =
    `Deck display: side ${readout.side}, ${track}${format}, ${STATUS_WORDS[readout.status]}, ` +
    `${readout.elapsed} elapsed, ${readout.remaining.slice(1)} remaining.`;
  if (!info) return base;
  const count = info.trackCount > 0 ? ` of ${info.trackCount}` : "";
  const what =
    info.title === ""
      ? ""
      : ` Track ${Number(readout.track)}${count}: ${info.title} by ${info.artist}, ${info.badge}${info.preview ? ", 30s preview" : ""}.`;
  return `${base}${what} Side ${readout.side}: ${info.sideElapsed} played, ${info.sideRemaining.slice(1)} left.`;
}
