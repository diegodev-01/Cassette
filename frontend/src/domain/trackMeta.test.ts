import { describe, expect, it } from "vitest";
import { makeTrack } from "../test/fixtures";
import {
  UNAVAILABLE_PLAYBACK,
  isPlaceholder,
  isPlayable,
  parseTrackMeta,
  placeholderTrack,
  toTrackMeta,
  trackFromMeta,
} from "./trackMeta";

const CACHED_AT = "2024-01-15T12:00:00.000Z";

describe("toTrackMeta", () => {
  it("copies the metadata and never the playback", () => {
    const meta = toTrackMeta(makeTrack({ audio_features: { energy: 0.5, valence: 0.4, tempo: 120 } }), CACHED_AT);
    expect(meta).not.toHaveProperty("playback");
    expect(JSON.stringify(meta)).not.toContain("cdnt-preview");
    expect(meta.cached_at).toBe(CACHED_AT);
    expect(meta.audio_features).toEqual({ energy: 0.5, valence: 0.4, tempo: 120 });
  });

  it("drops keys that are not part of the Track contract", () => {
    const track = { ...makeTrack(), secret: "x" } as ReturnType<typeof makeTrack>;
    expect(toTrackMeta(track, CACHED_AT)).not.toHaveProperty("secret");
  });
});

describe("parseTrackMeta", () => {
  const valid = () => toTrackMeta(makeTrack(), CACHED_AT);

  it("accepts a valid record", () => {
    expect(parseTrackMeta(valid())).toEqual(valid());
  });

  it("drops playback and unknown keys, and recomputes the badge", () => {
    const parsed = parseTrackMeta({
      ...valid(),
      source_badge: "via Nowhere",
      playback: { type: "preview", url: "https://x/a.mp3" },
      extra: 1,
    });
    expect(parsed).not.toHaveProperty("playback");
    expect(parsed).not.toHaveProperty("extra");
    expect(parsed?.source_badge).toBe("via Deezer");
  });

  it.each([
    ["a bad track_id", { track_id: "nope" }],
    ["a prefix that does not match the source", { source: "iTunes" }],
    ["an unknown source", { source: "Napster" }],
    ["an empty title", { title: "  " }],
    ["a non-string artist", { artist: 4 }],
    ["a zero duration", { duration_sec: 0 }],
    ["a missing cached_at", { cached_at: undefined }],
  ])("rejects %s", (_name, patch) => {
    expect(parseTrackMeta({ ...valid(), ...patch })).toBeNull();
  });

  it("nulls an unsafe album art URL and invalid audio features", () => {
    const parsed = parseTrackMeta({
      ...valid(),
      album_art_url: "javascript:alert(1)",
      audio_features: { energy: 3, valence: 0.1, tempo: 100 },
    });
    expect(parsed?.album_art_url).toBeNull();
    expect(parsed?.audio_features).toBeNull();
  });

  it("returns null for non-objects", () => {
    expect(parseTrackMeta(null)).toBeNull();
    expect(parseTrackMeta("x")).toBeNull();
    expect(parseTrackMeta([])).toBeNull();
  });
});

describe("track helpers", () => {
  it("trackFromMeta has unavailable playback", () => {
    const track = trackFromMeta(toTrackMeta(makeTrack(), CACHED_AT));
    expect(track.playback).toEqual(UNAVAILABLE_PLAYBACK);
    expect(isPlayable(track)).toBe(false);
    expect(track).not.toHaveProperty("cached_at");
  });

  it("isPlayable needs a stream or preview with a URL", () => {
    expect(isPlayable(makeTrack())).toBe(true);
    expect(isPlayable(makeTrack({ playback: { type: "stream", url: "https://x/s" } }))).toBe(true);
    expect(isPlayable(makeTrack({ playback: { type: "preview", url: null } }))).toBe(false);
    expect(isPlayable(makeTrack({ playback: { type: "external_only", url: "https://x" } }))).toBe(false);
  });

  it("placeholderTrack keeps the id and counts as zero seconds", () => {
    const track = placeholderTrack("sc_77");
    expect(track).toMatchObject({ track_id: "sc_77", source: "SoundCloud", source_badge: "via SoundCloud", duration_sec: 0 });
    expect(isPlaceholder(track)).toBe(true);
    expect(isPlaceholder(makeTrack())).toBe(false);
    expect(isPlayable(track)).toBe(false);
  });
});
