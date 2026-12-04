import { describe, expect, it } from "vitest";
import { makeTrack } from "../test/fixtures";
import { PREVIEW_LENGTH_SEC, isPreviewTrack, playableLength } from "./length";

const preview = makeTrack({ duration_sec: 224, playback: { type: "preview", url: "https://x/p.mp3" } });
const stream = makeTrack({ duration_sec: 187, playback: { type: "stream", url: "https://x/s.mp3" } });

describe("playableLength", () => {
  it("is 30 seconds for a preview before the length is known", () => {
    expect(PREVIEW_LENGTH_SEC).toBe(30);
    expect(playableLength(preview)).toBe(30);
  });

  it("is duration_sec for a stream before the length is known", () => {
    expect(playableLength(stream)).toBe(187);
  });

  it("is the measured length once known", () => {
    expect(playableLength(preview, 29.6)).toBe(29.6);
    expect(playableLength(stream, 190.2)).toBe(190.2);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 0, -1, null, undefined])(
    "ignores a measured length of %s",
    (measured) => {
      expect(playableLength(preview, measured)).toBe(30);
      expect(playableLength(stream, measured)).toBe(187);
    },
  );
});

describe("isPreviewTrack", () => {
  it("is true only for preview playback", () => {
    expect(isPreviewTrack(preview)).toBe(true);
    expect(isPreviewTrack(stream)).toBe(false);
  });
});
