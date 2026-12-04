import type { Track } from "./track";

/**
 * Mirrors `POST /recommend-side-b` (backend/app/models/side_b.py, design.md "API Contracts").
 * Field names stay snake_case because they are the wire format.
 */

export type Intent = "SAME_VIBE" | "DEEP_CUT_DISCOVERY" | "PLOT_TWIST";

/** Why `side_b_tracks` is empty. Set only when it is empty. */
export type SideBReason =
  | "insufficient_audio_features"
  | "dataset_unavailable"
  | "no_candidates"
  | "no_playable_matches";

/**
 * Where a Side B entry came from. `catalog`: picked from the mood dataset. `discovery`: a fresh
 * pick found through an external catalog lookup.
 */
export type SideBOrigin = "catalog" | "discovery";

/**
 * A Side B track plus the note that explains why it was picked. The note and the origin are not
 * part of `Track`.
 */
export interface SideBEntry {
  track: Track;
  explainability_note: string;
  origin: SideBOrigin;
}

export interface RecommendSideBRequest {
  /** 1 to 100 tracks. */
  side_a_tracks: Track[];
  intent: Intent;
  /** Full Side B capacity in seconds, 60 to 2700. */
  max_side_sec: number;
}

/** Estimated Side A tracks, by what supplied their features. */
export interface EstimatedBy {
  /** Mean of the catalog rows by the same artist. */
  artist: number;
  /** Built from the track's genre and mood tags. */
  genre: number;
  /** The catalog average: nothing was known about the track. */
  default: number;
}

/**
 * Where the Side A mood profile came from (backend/app/models/side_b.py). `exact` tracks had
 * features, from the request or the catalog. `estimated` tracks were estimated, split in
 * `estimated_by`. `ignored` tracks could not be used. `exact + estimated + ignored` is the number
 * of Side A tracks sent, and `estimated_by` adds up to `estimated`.
 */
export interface ProfileMatch {
  exact: number;
  estimated: number;
  ignored: number;
  estimated_by: EstimatedBy;
}

export interface RecommendSideBResponse {
  side_b_tracks: SideBEntry[];
  reason: SideBReason | null;
  /** Sent for every reason, including an empty result. */
  profile_match: ProfileMatch;
}
