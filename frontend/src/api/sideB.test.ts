import { afterEach, describe, expect, it, vi } from "vitest";
import { config } from "../config";
import { makeProfileMatch, makeTrack } from "../test/fixtures";
import type {
  ProfileMatch,
  RecommendSideBRequest,
  RecommendSideBResponse,
  ReplaceSideBRequest,
} from "../types/sideB";
import { SideBUnavailableError, recommendSideB, replaceSideBTrack } from "./sideB";

function mockFetch(impl: (...args: Parameters<typeof fetch>) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal("fetch", fn);
  return fn;
}

function jsonResponse(body: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

const request: RecommendSideBRequest = {
  side_a_tracks: [makeTrack({ track_id: "dz_1" })],
  intent: "DEEP_CUT_DISCOVERY",
  max_side_sec: 1800,
};

const entry = (id: string, note = `Because ${id}`) => ({
  track: makeTrack({ track_id: id }),
  explainability_note: note,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("RecommendSideBResponse type", () => {
  it("has the wire shape of the backend, with a required profile_match", () => {
    const match = {
      exact: 2,
      estimated: 1,
      ignored: 0,
      estimated_by: { artist: 0, genre: 1, default: 0 },
    } satisfies ProfileMatch;
    const response = {
      side_b_tracks: [],
      reason: null,
      profile_match: match,
      source_mix: { live: 0, catalog: 0 },
      fallback_reason: "none",
      language_mix: { in_pool: 0, unknown: 0, out_of_pool: 0 },
      language_fallback: false,
    } satisfies RecommendSideBResponse;
    // @ts-expect-error profile_match is required: the backend sends it for every reason.
    const missing: RecommendSideBResponse = {
      side_b_tracks: [],
      reason: null,
      source_mix: { live: 0, catalog: 0 },
      fallback_reason: "none",
      language_mix: { in_pool: 0, unknown: 0, out_of_pool: 0 },
      language_fallback: false,
    };
    expect(Object.keys(response).sort()).toEqual([
      "fallback_reason",
      "language_fallback",
      "language_mix",
      "profile_match",
      "reason",
      "side_b_tracks",
      "source_mix",
    ]);
    expect(missing).toBeDefined();
  });
});

describe("recommendSideB", () => {
  it("POSTs the request as JSON to /recommend-side-b and passes the signal", async () => {
    const fetchMock = mockFetch(async () => jsonResponse({ side_b_tracks: [], reason: "no_candidates" }));
    const controller = new AbortController();

    await recommendSideB(request, { signal: controller.signal });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${config.apiBaseUrl}/recommend-side-b`);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ "Content-Type": "application/json" });
    expect(init?.signal).toBe(controller.signal);
    expect(JSON.parse(init?.body as string)).toEqual({
      side_a_tracks: request.side_a_tracks,
      intent: "DEEP_CUT_DISCOVERY",
      max_side_sec: 1800,
    });
  });

  it("sends exclude_track_ids when the request has them", async () => {
    const fetchMock = mockFetch(async () => jsonResponse({ side_b_tracks: [], reason: "no_candidates" }));
    await recommendSideB({ ...request, exclude_track_ids: ["dz_5", "it_6"] });
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string).exclude_track_ids).toEqual([
      "dz_5",
      "it_6",
    ]);
  });

  it("returns entries as {track, explainability_note} with a null reason", async () => {
    mockFetch(async () =>
      jsonResponse({ side_b_tracks: [entry("dz_5", "Similar mood."), entry("it_6")], reason: null }),
    );
    const result = await recommendSideB(request);
    expect(result.reason).toBeNull();
    expect(result.side_b_tracks.map((e) => [e.track.track_id, e.explainability_note])).toEqual([
      ["dz_5", "Similar mood."],
      ["it_6", "Because it_6"],
    ]);
  });

  it("keeps origin: live, reads the legacy discovery as live, and maps a missing or unknown origin to catalog", async () => {
    mockFetch(async () =>
      jsonResponse({
        side_b_tracks: [
          { ...entry("dz_1"), origin: "live" },
          { ...entry("dz_2"), origin: "catalog" },
          entry("dz_3"),
          { ...entry("dz_4"), origin: "mystery" },
          { ...entry("dz_5"), origin: null },
          { ...entry("dz_6"), origin: 7 },
        ],
        reason: null,
      }),
    );
    const result = await recommendSideB(request);
    expect(result.side_b_tracks.map((e) => [e.track.track_id, e.origin])).toEqual([
      ["dz_1", "live"],
      ["dz_2", "catalog"],
      ["dz_3", "catalog"],
      ["dz_4", "catalog"],
      ["dz_5", "catalog"],
      ["dz_6", "catalog"],
    ]);
  });

  it("reads the legacy discovery origin as live", async () => {
    mockFetch(async () =>
      jsonResponse({ side_b_tracks: [{ ...entry("dz_1"), origin: "discovery" }], reason: null }),
    );
    expect((await recommendSideB(request)).side_b_tracks[0].origin).toBe("live");
  });

  describe("source_mix and fallback_reason", () => {
    const tracks = [
      { ...entry("dz_1"), origin: "live" },
      { ...entry("dz_2"), origin: "catalog" },
      { ...entry("dz_3"), origin: "live" },
    ];

    it("returns the source_mix from the body", async () => {
      mockFetch(async () =>
        jsonResponse({ side_b_tracks: tracks, reason: null, source_mix: { live: 2, catalog: 1 } }),
      );
      expect((await recommendSideB(request)).source_mix).toEqual({ live: 2, catalog: 1 });
    });

    it.each([
      ["missing", undefined],
      ["null", null],
      ["not an object", "2/1"],
      ["has a negative count", { live: -1, catalog: 4 }],
      ["has a fractional count", { live: 1.5, catalog: 1.5 }],
      ["lacks a key", { live: 3 }],
      ["does not add up to the entries", { live: 3, catalog: 3 }],
    ])("derives the source_mix from the entries when it is %s", async (_name, source_mix) => {
      mockFetch(async () => jsonResponse({ side_b_tracks: tracks, reason: null, source_mix }));
      expect((await recommendSideB(request)).source_mix).toEqual({ live: 2, catalog: 1 });
    });

    it("derives a zero mix for an empty result and counts the legacy discovery as live", async () => {
      mockFetch(async () => jsonResponse({ side_b_tracks: [], reason: "no_candidates" }));
      expect((await recommendSideB(request)).source_mix).toEqual({ live: 0, catalog: 0 });
      mockFetch(async () =>
        jsonResponse({ side_b_tracks: [{ ...entry("dz_1"), origin: "discovery" }], reason: null }),
      );
      expect((await recommendSideB(request)).source_mix).toEqual({ live: 1, catalog: 0 });
    });

    it.each(["none", "too_few_live", "live_timeout", "live_rate_limited", "live_error", "live_disabled"])(
      "returns the %s fallback_reason",
      async (fallback_reason) => {
        mockFetch(async () => jsonResponse({ side_b_tracks: tracks, reason: null, fallback_reason }));
        expect((await recommendSideB(request)).fallback_reason).toBe(fallback_reason);
      },
    );

    it.each([["something_new"], [null], [3], [{}], [undefined]])(
      "reads an unknown fallback_reason (%j) as none",
      async (fallback_reason) => {
        mockFetch(async () => jsonResponse({ side_b_tracks: tracks, reason: null, fallback_reason }));
        expect((await recommendSideB(request)).fallback_reason).toBe("none");
      },
    );
  });

  it.each([
    "insufficient_audio_features",
    "dataset_unavailable",
    "no_candidates",
    "no_playable_matches",
  ])("returns the %s reason", async (reason) => {
    mockFetch(async () =>
      jsonResponse({ side_b_tracks: [], reason, profile_match: makeProfileMatch({ exact: 0, ignored: 1 }) }),
    );
    expect(await recommendSideB(request)).toEqual({
      side_b_tracks: [],
      reason,
      profile_match: makeProfileMatch({ exact: 0, ignored: 1 }),
      source_mix: { live: 0, catalog: 0 },
      fallback_reason: "none",
      language_mix: { in_pool: 0, unknown: 0, out_of_pool: 0 },
      language_fallback: false,
    });
  });

  it("returns profile_match from the body", async () => {
    const profile_match = {
      exact: 2,
      estimated: 3,
      ignored: 1,
      estimated_by: { artist: 1, genre: 1, default: 1 },
    };
    mockFetch(async () => jsonResponse({ side_b_tracks: [entry("dz_5")], reason: null, profile_match }));
    expect((await recommendSideB(request)).profile_match).toEqual(profile_match);
  });

  it("reads the previous {matched, ignored} shape, with matched as exact", async () => {
    mockFetch(async () =>
      jsonResponse({
        side_b_tracks: [entry("dz_5")],
        reason: null,
        profile_match: { matched: 2, ignored: 1 },
      }),
    );
    expect((await recommendSideB(request)).profile_match).toEqual({
      exact: 2,
      estimated: 0,
      ignored: 1,
      estimated_by: { artist: 0, genre: 0, default: 0 },
    });
  });

  const valid = { exact: 1, estimated: 2, ignored: 0, estimated_by: { artist: 1, genre: 1, default: 0 } };
  it.each([
    ["is missing (an older backend)", undefined],
    ["is null", null],
    ["is not an object", "2 of 3"],
    ["is an empty object", {}],
    ["has a negative count", { ...valid, exact: -1 }],
    ["has a count that is not an integer", { ...valid, ignored: 1.5 }],
    ["has a count that is not a number", { ...valid, estimated: "2" }],
    ["lacks estimated_by", { exact: 1, estimated: 2, ignored: 0 }],
    ["has an estimated_by that is not an object", { ...valid, estimated_by: 3 }],
    ["has an estimated_by with a missing key", { ...valid, estimated_by: { artist: 1, genre: 1 } }],
    ["has an estimated_by with a bad count", { ...valid, estimated_by: { artist: -1, genre: 3, default: 0 } }],
    ["has an estimated_by that does not add up", { ...valid, estimated_by: { artist: 1, genre: 1, default: 1 } }],
    ["is the old shape with a bad count", { matched: -1, ignored: 2 }],
    ["is the old shape missing a field", { matched: 2 }],
  ])("counts every Side A track as exact when profile_match %s", async (_name, profile_match) => {
    mockFetch(async () => jsonResponse({ side_b_tracks: [entry("dz_5")], reason: null, profile_match }));
    expect((await recommendSideB(request)).profile_match).toEqual({
      exact: request.side_a_tracks.length,
      estimated: 0,
      ignored: 0,
      estimated_by: { artist: 0, genre: 0, default: 0 },
    });
  });

  it("turns a reason it does not know into null", async () => {
    mockFetch(async () => jsonResponse({ side_b_tracks: [], reason: "something_new" }));
    expect((await recommendSideB(request)).reason).toBeNull();
  });

  it("throws SideBUnavailableError when the network fails", async () => {
    mockFetch(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(recommendSideB(request)).rejects.toBeInstanceOf(SideBUnavailableError);
  });

  it.each([400, 422, 500, 503])("throws SideBUnavailableError on status %i", async (status) => {
    mockFetch(async () => jsonResponse({ detail: "no" }, { status }));
    await expect(recommendSideB(request)).rejects.toBeInstanceOf(SideBUnavailableError);
  });

  it.each([
    ["a body that is not JSON", () => new Response("<html>", { status: 200 })],
    ["a body without side_b_tracks", () => jsonResponse({ reason: null })],
    ["side_b_tracks that is not a list", () => jsonResponse({ side_b_tracks: {}, reason: null })],
    ["an entry without a note", () => jsonResponse({ side_b_tracks: [{ track: makeTrack() }] })],
    ["an entry without a track", () => jsonResponse({ side_b_tracks: [{ explainability_note: "n" }] })],
    ["a null body", () => jsonResponse(null)],
  ])("throws SideBUnavailableError for %s", async (_name, respond) => {
    mockFetch(async () => respond());
    await expect(recommendSideB(request)).rejects.toBeInstanceOf(SideBUnavailableError);
  });

  it("rejects with the original AbortError when aborted", async () => {
    const controller = new AbortController();
    mockFetch(async (_url, init) => {
      controller.abort();
      throw init?.signal?.reason;
    });
    await expect(recommendSideB(request, { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
  });
});

describe("replaceSideBTrack", () => {
  const replaceRequest: ReplaceSideBRequest = {
    side_a_tracks: [makeTrack({ track_id: "dz_1" })],
    intent: "SAME_VIBE",
    max_side_sec: 1800,
    side_b_tracks: [makeTrack({ track_id: "dz_8" }), makeTrack({ track_id: "dz_9" })],
    replace_index: 1,
    exclude_track_ids: ["dz_30"],
  };

  it("POSTs the request as JSON to /recommend-side-b/replace and passes the signal", async () => {
    const fetchMock = mockFetch(async () => jsonResponse({ entry: { ...entry("dz_5"), origin: "live" } }));
    const controller = new AbortController();

    await replaceSideBTrack(replaceRequest, { signal: controller.signal });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${config.apiBaseUrl}/recommend-side-b/replace`);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({ "Content-Type": "application/json" });
    expect(init?.signal).toBe(controller.signal);
    expect(JSON.parse(init?.body as string)).toEqual(JSON.parse(JSON.stringify(replaceRequest)));
  });

  it("returns the replacement with its note and origin, and the profile and fallback", async () => {
    mockFetch(async () =>
      jsonResponse({
        entry: { ...entry("dz_5", "Smooth."), origin: "live" },
        reason: null,
        profile_match: makeProfileMatch({ exact: 3 }),
        fallback_reason: "too_few_live",
      }),
    );
    const result = await replaceSideBTrack(replaceRequest);
    expect(result.entry).toMatchObject({ explainability_note: "Smooth.", origin: "live" });
    expect(result.entry?.track.track_id).toBe("dz_5");
    expect(result.reason).toBeNull();
    expect(result.profile_match).toEqual(makeProfileMatch({ exact: 3 }));
    expect(result.fallback_reason).toBe("too_few_live");
  });

  it.each([
    ["live", "live"],
    ["discovery", "live"],
    ["catalog", "catalog"],
    [undefined, "catalog"],
    ["mystery", "catalog"],
  ])("reads the entry origin %j as %s", async (origin, expected) => {
    mockFetch(async () => jsonResponse({ entry: { ...entry("dz_5"), origin } }));
    expect((await replaceSideBTrack(replaceRequest)).entry?.origin).toBe(expected);
  });

  it("returns no entry and no_replacement when nothing fits", async () => {
    mockFetch(async () =>
      jsonResponse({
        entry: null,
        reason: "no_replacement",
        profile_match: makeProfileMatch(),
        fallback_reason: "live_timeout",
      }),
    );
    expect(await replaceSideBTrack(replaceRequest)).toEqual({
      entry: null,
      reason: "no_replacement",
      profile_match: makeProfileMatch(),
      fallback_reason: "live_timeout",
    });
  });

  it("reads a missing entry as no_replacement even when the reason is missing or unknown", async () => {
    for (const body of [{}, { entry: null, reason: "other" }]) {
      mockFetch(async () => jsonResponse(body));
      const result = await replaceSideBTrack(replaceRequest);
      expect(result.entry).toBeNull();
      expect(result.reason).toBe("no_replacement");
    }
  });

  it("counts every Side A track as exact and reads an unknown fallback as none for an older body", async () => {
    mockFetch(async () => jsonResponse({ entry: entry("dz_5"), fallback_reason: "later" }));
    const result = await replaceSideBTrack(replaceRequest);
    expect(result.profile_match).toEqual(makeProfileMatch({ exact: 1 }));
    expect(result.fallback_reason).toBe("none");
  });

  it("throws SideBUnavailableError when the network fails", async () => {
    mockFetch(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(replaceSideBTrack(replaceRequest)).rejects.toBeInstanceOf(SideBUnavailableError);
  });

  it.each([400, 422, 500, 503])("throws SideBUnavailableError on status %i", async (status) => {
    mockFetch(async () => jsonResponse({ detail: "no" }, { status }));
    await expect(replaceSideBTrack(replaceRequest)).rejects.toBeInstanceOf(SideBUnavailableError);
  });

  it.each([
    ["a body that is not JSON", () => new Response("<html>", { status: 200 })],
    ["a null body", () => jsonResponse(null)],
    ["an entry without a note", () => jsonResponse({ entry: { track: makeTrack() } })],
    ["an entry without a track", () => jsonResponse({ entry: { explainability_note: "n" } })],
    ["an entry that is not an object", () => jsonResponse({ entry: "dz_5" })],
  ])("throws SideBUnavailableError for %s", async (_name, respond) => {
    mockFetch(async () => respond());
    await expect(replaceSideBTrack(replaceRequest)).rejects.toBeInstanceOf(SideBUnavailableError);
  });

  it("rejects with the original AbortError when aborted", async () => {
    const controller = new AbortController();
    mockFetch(async (_url, init) => {
      controller.abort();
      throw init?.signal?.reason;
    });
    await expect(replaceSideBTrack(replaceRequest, { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
  });
});

describe("playback freshness stamp", () => {
  const NOW = 1_800_000_000_000;

  afterEach(() => {
    vi.useRealTimers();
  });

  const stampAt = (time: number) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(time);
  };

  it("stamps every Side B track with the time the response arrived, keeping its URL", async () => {
    stampAt(NOW);
    mockFetch(async () => jsonResponse({ side_b_tracks: [entry("dz_1"), entry("dz_2")], reason: null }));

    const result = await recommendSideB(request);

    for (const { track } of result.side_b_tracks) {
      expect(track.playback).toEqual({ type: "preview", url: "https://cdnt-preview.dzcdn.net/p.mp3", resolvedAt: NOW });
    }
  });

  it("uses the time of the response, not of the request", async () => {
    stampAt(NOW);
    mockFetch(async () => {
      vi.setSystemTime(NOW + 4_000);
      return jsonResponse({ side_b_tracks: [entry("dz_1")], reason: null });
    });
    expect((await recommendSideB(request)).side_b_tracks[0].track.playback.resolvedAt).toBe(NOW + 4_000);
  });

  it("stamps the replacement entry and nothing when there is none", async () => {
    stampAt(NOW);
    mockFetch(async () => jsonResponse({ entry: entry("dz_5") }));
    const replace: ReplaceSideBRequest = {
      side_a_tracks: [makeTrack({ track_id: "dz_1" })],
      intent: "SAME_VIBE",
      max_side_sec: 1800,
      side_b_tracks: [makeTrack({ track_id: "dz_8" })],
      replace_index: 0,
    };
    expect((await replaceSideBTrack(replace)).entry?.track.playback.resolvedAt).toBe(NOW);

    mockFetch(async () => jsonResponse({ entry: null, reason: "no_replacement" }));
    expect((await replaceSideBTrack(replace)).entry).toBeNull();
  });

  it("keeps a track with no URL unplayable", async () => {
    stampAt(NOW);
    const noUrl = {
      ...entry("dz_1"),
      track: makeTrack({ track_id: "dz_1", playback: { type: "external_only", url: null } }),
    };
    mockFetch(async () => jsonResponse({ side_b_tracks: [noUrl], reason: null }));
    const [first] = (await recommendSideB(request)).side_b_tracks;
    expect(first.track.playback).toMatchObject({ type: "external_only", url: null });
  });
});

describe("Side B languages in the API client", () => {
  it.each([
    ["a single language", ["es"]],
    ["several languages", ["en", "es"]],
    ["any language", []],
  ] as const)("sends languages for %s when generating", async (_name, languages) => {
    const fetchMock = mockFetch(async () => jsonResponse({ side_b_tracks: [], reason: "no_candidates" }));
    await recommendSideB({ ...request, languages: [...languages] });
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string).languages).toEqual(languages);
  });

  it.each([
    ["a single language", ["es"]],
    ["several languages", ["en", "es"]],
    ["any language", []],
  ] as const)("sends languages for %s when replacing", async (_name, languages) => {
    const fetchMock = mockFetch(async () => jsonResponse({ entry: null, reason: "no_replacement" }));
    await replaceSideBTrack({
      side_a_tracks: [makeTrack({ track_id: "dz_1" })],
      intent: "SAME_VIBE",
      max_side_sec: 1800,
      side_b_tracks: [makeTrack({ track_id: "dz_2" })],
      replace_index: 0,
      languages: [...languages],
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string).languages).toEqual(languages);
  });

  it("reads each entry's language, and null for a missing or unsupported one", async () => {
    mockFetch(async () =>
      jsonResponse({
        side_b_tracks: [
          { ...entry("dz_1"), language: "es" },
          { ...entry("dz_2"), language: null },
          entry("dz_3"),
          { ...entry("dz_4"), language: "xx" },
          { ...entry("dz_5"), language: 3 },
        ],
        reason: null,
      }),
    );
    const result = await recommendSideB(request);
    expect(result.side_b_tracks.map((e) => e.language)).toEqual(["es", null, null, null, null]);
  });

  it("reads language_mix and language_fallback from the body", async () => {
    mockFetch(async () =>
      jsonResponse({
        side_b_tracks: [{ ...entry("dz_1"), language: "es" }, { ...entry("dz_2"), language: "fr" }],
        reason: null,
        language_mix: { in_pool: 1, unknown: 0, out_of_pool: 1 },
        language_fallback: true,
      }),
    );
    const result = await recommendSideB({ ...request, languages: ["es"] });
    expect(result.language_mix).toEqual({ in_pool: 1, unknown: 0, out_of_pool: 1 });
    expect(result.language_fallback).toBe(true);
  });

  it("derives them from the entries and the request when the backend does not send them", async () => {
    mockFetch(async () =>
      jsonResponse({
        side_b_tracks: [
          { ...entry("dz_1"), language: "es" },
          { ...entry("dz_2"), language: "fr" },
          entry("dz_3"),
        ],
        reason: null,
      }),
    );
    const pool = await recommendSideB({ ...request, languages: ["es"] });
    expect(pool.language_mix).toEqual({ in_pool: 1, unknown: 1, out_of_pool: 1 });
    expect(pool.language_fallback).toBe(true);

    const nonLatin = await recommendSideB({ ...request, languages: ["ja"] });
    expect(nonLatin.language_mix).toEqual({ in_pool: 0, unknown: 0, out_of_pool: 3 });

    const any = await recommendSideB(request);
    expect(any.language_mix).toEqual({ in_pool: 2, unknown: 1, out_of_pool: 0 });
    expect(any.language_fallback).toBe(false);
  });

  it.each([
    ["a mix that does not add up", { in_pool: 5, unknown: 0, out_of_pool: 0 }],
    ["a malformed mix", { in_pool: "1", unknown: 0, out_of_pool: 0 }],
    ["a negative mix", { in_pool: -1, unknown: 2, out_of_pool: 0 }],
    ["null", null],
  ])("derives language_mix when the body has %s", async (_name, language_mix) => {
    mockFetch(async () =>
      jsonResponse({ side_b_tracks: [{ ...entry("dz_1"), language: "es" }], reason: null, language_mix }),
    );
    expect((await recommendSideB({ ...request, languages: ["es"] })).language_mix).toEqual({
      in_pool: 1,
      unknown: 0,
      out_of_pool: 0,
    });
  });

  it("reads the language of a replacement entry", async () => {
    mockFetch(async () =>
      jsonResponse({ entry: { ...entry("dz_9"), origin: "live", language: "ja" }, reason: null }),
    );
    const response = await replaceSideBTrack({
      side_a_tracks: [makeTrack({ track_id: "dz_1" })],
      intent: "SAME_VIBE",
      max_side_sec: 1800,
      side_b_tracks: [makeTrack({ track_id: "dz_2" })],
      replace_index: 0,
      languages: ["ja"],
    });
    expect(response.entry?.language).toBe("ja");
  });
});

