import type { Source } from "../types/track";

/**
 * The one definition of a valid `track_id` on the wire. The backend uses the same pattern for
 * `POST /tracks/resolve`, and the saved tape and the share payload validate with it too
 * (design.md "API Contracts" and "Sharing").
 */
export const TRACK_ID_REGEX = /^(sc|sp|dz|it|jm|au|ds)_[A-Za-z0-9]{1,64}$/;

/** At most this many tracks per side in a saved tape or share payload. */
export const MAX_TRACKS_PER_SIDE = 100;

export function isTrackId(value: unknown): value is string {
  return typeof value === "string" && TRACK_ID_REGEX.test(value);
}

const SOURCE_BY_PREFIX: Record<string, Source> = {
  sc: "SoundCloud",
  sp: "Spotify",
  dz: "Deezer",
  it: "iTunes",
  jm: "Jamendo",
  au: "Audius",
  ds: "Dataset",
};

/** The source named by the prefix of a valid `track_id`. Parsing splits on the first `_`. */
export function sourceOfTrackId(trackId: string): Source | null {
  const prefix = trackId.split("_", 1)[0];
  return Object.hasOwn(SOURCE_BY_PREFIX, prefix) ? SOURCE_BY_PREFIX[prefix] : null;
}
