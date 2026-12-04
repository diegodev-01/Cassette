import { describe, expect, it } from "vitest";
import { makeProfileMatch } from "../test/fixtures";
import {
  SIDE_B_GENERAL_MIX_MESSAGE,
  SIDE_B_REASON_MESSAGES,
  fallbackMessage,
  profileMatchMessage,
  sideBReasonMessage,
} from "./sideBMessages";

describe("profileMatchMessage", () => {
  it("has no line when every track came from the catalog", () => {
    expect(profileMatchMessage(makeProfileMatch({ exact: 4 }))).toBeNull();
  });

  it("has no line when nothing was estimated, even if a track was ignored", () => {
    expect(profileMatchMessage(makeProfileMatch({ exact: 2, ignored: 1 }))).toBeNull();
  });

  it("says how many tracks are from the catalog and how many were estimated", () => {
    const match = makeProfileMatch({
      exact: 2,
      estimated: 3,
      estimated_by: { artist: 2, genre: 1, default: 0 },
    });
    expect(profileMatchMessage(match)).toBe(
      "Mood profile: 2 tracks from our catalog, 3 estimated from artist/genre info.",
    );
  });

  it("uses singular and plural", () => {
    expect(
      profileMatchMessage(
        makeProfileMatch({ exact: 1, estimated: 1, estimated_by: { artist: 1, genre: 0, default: 0 } }),
      ),
    ).toBe("Mood profile: 1 track from our catalog, 1 estimated from artist/genre info.");
    expect(
      profileMatchMessage(
        makeProfileMatch({ exact: 0, estimated: 1, estimated_by: { artist: 0, genre: 1, default: 0 } }),
      ),
    ).toBe("Mood profile: 1 track estimated from artist/genre info.");
  });

  it("mentions tracks without mood info that were left out of a profile that has better ones", () => {
    const match = makeProfileMatch({
      exact: 2,
      estimated: 1,
      estimated_by: { artist: 0, genre: 0, default: 1 },
    });
    expect(profileMatchMessage(match)).toBe(
      "Mood profile: 2 tracks from our catalog, 1 without mood info (not used).",
    );
  });

  it("explains the general mix when every track fell back to the average", () => {
    const match = makeProfileMatch({
      exact: 0,
      estimated: 3,
      estimated_by: { artist: 0, genre: 0, default: 3 },
    });
    expect(profileMatchMessage(match)).toBe(SIDE_B_GENERAL_MIX_MESSAGE);
    expect(SIDE_B_GENERAL_MIX_MESSAGE).toBe(
      "We didn't have mood info for these tracks, so this Side B is a general mix — add a track marked “Mood data” to steer it.",
    );
  });
});

describe("sideBReasonMessage", () => {
  it("has the rewritten message for the rare insufficient_audio_features reason", () => {
    expect(sideBReasonMessage("insufficient_audio_features")).toBe(
      "We couldn't use these Side A tracks to build a mood profile — try adding a different track.",
    );
    expect(SIDE_B_REASON_MESSAGES.insufficient_audio_features).not.toMatch(/mood catalog/i);
  });
});

describe("fallbackMessage", () => {
  it("explains too few live tracks", () => {
    expect(fallbackMessage("too_few_live")).toBe(
      "Live search found only a few tracks, so we topped up from our mood catalog.",
    );
  });

  it.each(["live_timeout", "live_rate_limited", "live_error"] as const)(
    "uses one wording for %s",
    (reason) => {
      expect(fallbackMessage(reason)).toBe(
        "Live search was slow or busy, so these come from our mood catalog.",
      );
    },
  );

  it.each(["none", "live_disabled"] as const)("has no line for %s", (reason) => {
    expect(fallbackMessage(reason)).toBeNull();
  });
});
