import { afterEach, describe, expect, it, vi } from "vitest";
import { config } from "../config";
import { makeTrack } from "../test/fixtures";
import type { ProfileMatch, RecommendSideBRequest, RecommendSideBResponse } from "../types/sideB";
import { SideBUnavailableError, recommendSideB } from "./sideB";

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
    const match = { matched: 2, ignored: 1 } satisfies ProfileMatch;
    const response = { side_b_tracks: [], reason: null, profile_match: match } satisfies RecommendSideBResponse;
    // @ts-expect-error profile_match is required: the backend sends it for every reason.
    const missing: RecommendSideBResponse = { side_b_tracks: [], reason: null };
    expect(Object.keys(response).sort()).toEqual(["profile_match", "reason", "side_b_tracks"]);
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

  it.each([
    "insufficient_audio_features",
    "dataset_unavailable",
    "no_candidates",
    "no_playable_matches",
  ])("returns the %s reason", async (reason) => {
    mockFetch(async () =>
      jsonResponse({ side_b_tracks: [], reason, profile_match: { matched: 0, ignored: 1 } }),
    );
    expect(await recommendSideB(request)).toEqual({
      side_b_tracks: [],
      reason,
      profile_match: { matched: 0, ignored: 1 },
    });
  });

  it("returns profile_match from the body", async () => {
    mockFetch(async () =>
      jsonResponse({
        side_b_tracks: [entry("dz_5")],
        reason: null,
        profile_match: { matched: 2, ignored: 1 },
      }),
    );
    expect((await recommendSideB(request)).profile_match).toEqual({ matched: 2, ignored: 1 });
  });

  it.each([
    ["is missing (an older backend)", undefined],
    ["is null", null],
    ["has a negative count", { matched: -1, ignored: 2 }],
    ["has a count that is not an integer", { matched: 1.5, ignored: 0 }],
    ["has a count that is not a number", { matched: "2", ignored: 0 }],
    ["lacks a field", { matched: 2 }],
  ])("counts every Side A track as matched when profile_match %s", async (_name, profile_match) => {
    mockFetch(async () => jsonResponse({ side_b_tracks: [entry("dz_5")], reason: null, profile_match }));
    expect((await recommendSideB(request)).profile_match).toEqual({
      matched: request.side_a_tracks.length,
      ignored: 0,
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
