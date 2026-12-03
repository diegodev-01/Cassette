/**
 * Mirrors the backend `Track` contract (backend/app/models/track.py and
 * .kiro/steering/architecture.md "Base Track Contract"). Field names stay
 * snake_case because they are the wire format.
 */

export type Source =
  | "SoundCloud"
  | "Spotify"
  | "Deezer"
  | "iTunes"
  | "Jamendo"
  | "Audius"
  | "Dataset";

export type PlaybackType = "stream" | "preview" | "embed" | "external_only";

export interface Playback {
  type: PlaybackType;
  url: string | null;
  /**
   * Client only: when `POST /tracks/resolve` returned this `playback`, as a `Date.now()` value.
   * It lives in memory, is never stored or shared, and tells the player whether the URL is
   * fresh enough to play inside the click (design.md "Player and Sharing").
   */
  resolvedAt?: number;
}

export interface AudioFeatures {
  energy: number;
  valence: number;
  tempo: number;
}

export interface Track {
  /** Globally unique, `<prefix>_<native_id>` (for example `dz_3135556`). */
  track_id: string;
  source: Source;
  /** `"via " + source`. */
  source_badge: string;
  title: string;
  artist: string;
  album_art_url: string | null;
  /** Full track length in seconds, never the preview length. */
  duration_sec: number;
  playback: Playback;
  tags: string[];
  /** Null until Phase 2 dataset enrichment. */
  audio_features: AudioFeatures | null;
}

/** Response body of `GET /search`. */
export interface SearchResponse {
  tracks: Track[];
}
