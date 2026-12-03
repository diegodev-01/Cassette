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

/** A Side B track plus the note that explains why it was picked. The note is not part of `Track`. */
export interface SideBEntry {
  track: Track;
  explainability_note: string;
}

export interface RecommendSideBRequest {
  /** 1 to 100 tracks. */
  side_a_tracks: Track[];
  intent: Intent;
  /** Full Side B capacity in seconds, 60 to 2700. */
  max_side_sec: number;
}

export interface RecommendSideBResponse {
  side_b_tracks: SideBEntry[];
  reason: SideBReason | null;
}
