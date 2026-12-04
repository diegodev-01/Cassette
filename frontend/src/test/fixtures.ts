import { DEFAULT_TAPE_DESIGN, type TapeDesign } from "../domain/design";
import { MIXTAPE_SCHEMA_VERSION, type Mixtape } from "../domain/mixtape";
import type { ProfileMatch, RecommendSideBResponse } from "../types/sideB";
import type { Track } from "../types/track";

export function makeDesign(overrides: Partial<TapeDesign> = {}): TapeDesign {
  return { ...DEFAULT_TAPE_DESIGN, ...overrides };
}

export function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    track_id: "dz_3135556",
    source: "Deezer",
    source_badge: "via Deezer",
    title: "Harder, Better, Faster, Stronger",
    artist: "Daft Punk",
    album_art_url: "https://cdn-images.dzcdn.net/images/cover/x/250x250.jpg",
    duration_sec: 224,
    playback: { type: "preview", url: "https://cdnt-preview.dzcdn.net/p.mp3" },
    tags: [],
    audio_features: null,
    ...overrides,
  };
}

/** A `profile_match` where every Side A track had catalog features, unless overridden. */
export function makeProfileMatch(overrides: Partial<ProfileMatch> = {}): ProfileMatch {
  return {
    exact: 1,
    estimated: 0,
    ignored: 0,
    estimated_by: { artist: 0, genre: 0, default: 0 },
    ...overrides,
  };
}

/**
 * A `POST /recommend-side-b` response: no reason, a catalog-only profile, `fallback_reason: "none"`,
 * a `source_mix` counted from the entries, and a `language_mix` for "any language" (counted from
 * the entries' `language`), unless overridden.
 */
export function makeSideBResponse(
  overrides: Partial<RecommendSideBResponse> = {},
): RecommendSideBResponse {
  const entries = overrides.side_b_tracks ?? [];
  const catalog = entries.filter((entry) => entry.origin === "catalog").length;
  const detected = entries.filter((entry) => entry.language).length;
  return {
    side_b_tracks: entries,
    reason: null,
    profile_match: makeProfileMatch(),
    source_mix: { live: entries.length - catalog, catalog },
    fallback_reason: "none",
    language_mix: { in_pool: detected, unknown: entries.length - detected, out_of_pool: 0 },
    language_fallback: false,
    ...overrides,
  };
}

export const TAPE_UUID = "0b8f4c1e-6a52-4f6e-9d3b-2f1c7a9e5d10";

export function makeMixtape(overrides: Partial<Mixtape> = {}): Mixtape {
  return {
    schema_version: MIXTAPE_SCHEMA_VERSION,
    id: TAPE_UUID,
    format: "C-60",
    side_a: [{ track_id: "dz_1" }, { track_id: "dz_2" }],
    side_b: [],
    design: DEFAULT_TAPE_DESIGN,
    created_at: "2024-01-15T12:00:00.000Z",
    updated_at: "2024-01-15T12:00:00.000Z",
    ...overrides,
  };
}
