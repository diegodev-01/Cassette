/**
 * Track metadata as cached in IndexedDB. A cached record never carries `playback`: preview
 * URLs from some sources are signed and short-lived, so they are always resolved fresh
 * (design.md "Player and Sharing").
 */
import type { AudioFeatures, Playback, Source, Track } from "../types/track";
import { sanitizeText } from "./design";
import { isTrackId, sourceOfTrackId } from "./trackId";

export interface TrackMeta extends Omit<Track, "playback"> {
  /** ISO time the metadata was written. */
  cached_at: string;
}

const SOURCES: readonly Source[] = [
  "SoundCloud",
  "Spotify",
  "Deezer",
  "iTunes",
  "Jamendo",
  "Audius",
  "Dataset",
];

const MAX_TEXT = 300;
const MAX_TAGS = 30;

/** What a track has when its audio URL is not known (offline, or not resolved). */
export const UNAVAILABLE_PLAYBACK: Playback = { type: "external_only", url: null };

/** True when the track has a usable stream or preview URL. */
export function isPlayable(track: Track): boolean {
  const { type, url } = track.playback;
  return (type === "stream" || type === "preview") && typeof url === "string" && url !== "";
}

/** Metadata only: an explicit allowlist, so `playback` and unknown keys can never be stored. */
export function toTrackMeta(track: Track, cachedAt: string): TrackMeta {
  return {
    track_id: track.track_id,
    source: track.source,
    source_badge: track.source_badge,
    title: track.title,
    artist: track.artist,
    album_art_url: track.album_art_url,
    duration_sec: track.duration_sec,
    tags: [...track.tags],
    audio_features: track.audio_features ? { ...track.audio_features } : null,
    cached_at: cachedAt,
  };
}

/** A track built from cached metadata. Its playback is unavailable until resolved. */
export function trackFromMeta(meta: TrackMeta): Track {
  return {
    track_id: meta.track_id,
    source: meta.source,
    source_badge: meta.source_badge,
    title: meta.title,
    artist: meta.artist,
    album_art_url: meta.album_art_url,
    duration_sec: meta.duration_sec,
    playback: UNAVAILABLE_PLAYBACK,
    tags: [...meta.tags],
    audio_features: meta.audio_features ? { ...meta.audio_features } : null,
  };
}

export const PLACEHOLDER_TITLE = "Unavailable track";

/**
 * Stand-in for a track on a loaded tape that has no cached metadata and could not be resolved.
 * It keeps its slot (and its `track_id`, so the tape still saves it) and counts as 0 seconds.
 */
export function placeholderTrack(trackId: string): Track {
  const source = sourceOfTrackId(trackId) ?? "Dataset";
  return {
    track_id: trackId,
    source,
    source_badge: `via ${source}`,
    title: PLACEHOLDER_TITLE,
    artist: trackId,
    album_art_url: null,
    duration_sec: 0,
    playback: UNAVAILABLE_PLAYBACK,
    tags: [],
    audio_features: null,
  };
}

/** Real tracks always last at least a second, so a zero length marks a placeholder. */
export function isPlaceholder(track: Track): boolean {
  return track.duration_sec === 0;
}

type Dict = Record<string, unknown>;

function asRecord(value: unknown): Dict | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Dict;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseAudioFeatures(value: unknown): AudioFeatures | null {
  const source = asRecord(value);
  if (!source) return null;
  const { energy, valence, tempo } = source;
  if (!isFiniteNumber(energy) || !isFiniteNumber(valence) || !isFiniteNumber(tempo)) return null;
  if (energy < 0 || energy > 1 || valence < 0 || valence > 1 || tempo <= 0) return null;
  return { energy, valence, tempo };
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Parses a cached record. Never throws. Returns `null` for an invalid record. Unknown keys
 * (including `playback`) are dropped, and `source_badge` is recomputed from `source`.
 */
export function parseTrackMeta(value: unknown): TrackMeta | null {
  try {
    const source = asRecord(value);
    if (!source) return null;

    const { track_id, title, artist, duration_sec, cached_at } = source;
    if (!isTrackId(track_id)) return null;
    if (typeof source.source !== "string" || !SOURCES.includes(source.source as Source)) {
      return null;
    }
    const sourceName = source.source as Source;
    if (sourceOfTrackId(track_id) !== sourceName) return null;

    if (typeof title !== "string" || typeof artist !== "string") return null;
    const cleanTitle = sanitizeText(title, MAX_TEXT);
    const cleanArtist = sanitizeText(artist, MAX_TEXT);
    if (!cleanTitle || !cleanArtist) return null;
    if (!isFiniteNumber(duration_sec) || duration_sec <= 0) return null;
    if (typeof cached_at !== "string") return null;

    const art = source.album_art_url;
    const albumArt = typeof art === "string" && isHttpUrl(art) ? art : null;

    const tags = Array.isArray(source.tags)
      ? source.tags
          .filter((tag): tag is string => typeof tag === "string")
          .slice(0, MAX_TAGS)
          .map((tag) => sanitizeText(tag, 60))
          .filter(Boolean)
      : [];

    return {
      track_id,
      source: sourceName,
      source_badge: `via ${sourceName}`,
      title: cleanTitle,
      artist: cleanArtist,
      album_art_url: albumArt,
      duration_sec,
      tags,
      audio_features: parseAudioFeatures(source.audio_features),
      cached_at,
    };
  } catch {
    return null;
  }
}
