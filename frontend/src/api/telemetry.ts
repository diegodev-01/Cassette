import { config } from "../config";
import { isTrackId } from "../domain/trackId";
import { isTelemetryEnabled } from "../storage/telemetryPreference";
import type { Intent, LanguageCode, SideBOrigin } from "../types/sideB";

/**
 * How the tape was shared. The backend accepts exactly these values.
 */
export type ShareMethod =
  | "copy_bar"
  | "copy_modal"
  | "qr_svg"
  | "qr_png"
  | "native_share"
  | "email"
  | "whatsapp"
  | "telegram"
  | "x"
  | "nfc";

/** What a share action calls when it succeeds. The page turns it into a `tape_shared` event. */
export type OnShared = (method: ShareMethod) => void;

export interface TrackPlayedEvent {
  event: "track_played";
  track_id: string;
  side: "A" | "B";
  /** `null` for a Side A track. */
  origin: SideBOrigin | null;
  /** `null` for a Side A track, or when the intent that made the track is not known. */
  intent: Intent | null;
  /** `null` for a Side A track, or when the language is not known. */
  language: LanguageCode | null;
  /** True when only the preview played. */
  preview: boolean;
}

export interface TapeSharedEvent {
  event: "tape_shared";
  method: ShareMethod;
  format: "C-60" | "C-90";
  side_a_count: number;
  side_b_count: number;
  /** The Side B language selection. Empty means any language. */
  languages: LanguageCode[];
}

export type TelemetryEvent = TrackPlayedEvent | TapeSharedEvent;

/** At most this many events per `THROTTLE_WINDOW_MS`, so a bug in a loop cannot flood the server. */
export const THROTTLE_MAX_EVENTS = 30;
export const THROTTLE_WINDOW_MS = 60_000;

const sentAt: number[] = [];

/** Forgets the events counted so far. For tests. */
export function resetTelemetryThrottle(): void {
  sentAt.length = 0;
}

function withinThrottle(now: number): boolean {
  while (sentAt.length > 0 && now - sentAt[0] >= THROTTLE_WINDOW_MS) sentAt.shift();
  if (sentAt.length >= THROTTLE_MAX_EVENTS) return false;
  sentAt.push(now);
  return true;
}

/**
 * Copies the event field by field, so the body can only hold what the backend allows: IDs, enums,
 * counts and language codes. No URL, title, artist or contact ever goes in, even if a caller
 * passes more than the type says. `null` when the event is malformed.
 */
function toBody(event: TelemetryEvent): TrackPlayedEvent | TapeSharedEvent | null {
  if (event.event === "track_played") {
    if (!isTrackId(event.track_id)) return null;
    return {
      event: "track_played",
      track_id: event.track_id,
      side: event.side,
      origin: event.origin,
      intent: event.intent,
      language: event.language,
      preview: event.preview === true,
    };
  }
  if (event.event === "tape_shared") {
    return {
      event: "tape_shared",
      method: event.method,
      format: event.format,
      side_a_count: event.side_a_count,
      side_b_count: event.side_b_count,
      languages: [...event.languages],
    };
  }
  return null;
}

/**
 * Sends one anonymous event to `POST /telemetry`, without waiting. It does nothing when the user
 * or the browser opted out, and drops events past the client throttle. It never throws, never
 * shows an error and returns nothing, so callers cannot wait on it. `keepalive` lets a request
 * started as the page closes still go out.
 */
export function reportEvent(event: TelemetryEvent): void {
  try {
    if (!isTelemetryEnabled()) return;
    const body = toBody(event);
    if (!body || !withinThrottle(Date.now())) return;
    void fetch(`${config.apiBaseUrl}/telemetry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => {
      // Telemetry is best effort.
    });
  } catch {
    // Telemetry is best effort.
  }
}

export type TrackPlayedInput = Omit<TrackPlayedEvent, "event">;
export type TapeSharedInput = Omit<TapeSharedEvent, "event">;

export function reportTrackPlayed(input: TrackPlayedInput): void {
  reportEvent({ event: "track_played", ...input });
}

export function reportTapeShared(input: TapeSharedInput): void {
  reportEvent({ event: "tape_shared", ...input });
}
