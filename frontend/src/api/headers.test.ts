import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeStoredTelemetry } from "../storage/telemetryPreference";
import { clearPrivacySignals, setPrivacySignals } from "../test/privacySignals";
import { makeTrack } from "../test/fixtures";
import { apiHeaders } from "./headers";
import { resolveTracks } from "./resolve";
import { searchTracks } from "./search";
import { recommendSideB, replaceSideBTrack } from "./sideB";

const OFF = { "X-Cassette-Telemetry": "off" };
const JSON_HEADERS = { "Content-Type": "application/json" };

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.localStorage.clear();
  fetchMock = vi.fn(async () => new Response("{}", { status: 500 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearPrivacySignals();
});

/** What each client sends, called once with the least a call needs. */
const CLIENTS: [string, () => Promise<unknown>, Record<string, string> | undefined][] = [
  ["searchTracks", () => searchTracks("daft"), undefined],
  ["resolveTracks", () => resolveTracks(["dz_1"]), JSON_HEADERS],
  [
    "recommendSideB",
    () =>
      recommendSideB({
        side_a_tracks: [makeTrack({ track_id: "dz_1" })],
        intent: "SAME_VIBE",
        max_side_sec: 1800,
      }),
    JSON_HEADERS,
  ],
  [
    "replaceSideBTrack",
    () =>
      replaceSideBTrack({
        side_a_tracks: [makeTrack({ track_id: "dz_1" })],
        intent: "SAME_VIBE",
        max_side_sec: 1800,
        side_b_tracks: [makeTrack({ track_id: "dz_2" })],
        replace_index: 0,
        exclude_track_ids: [],
        languages: [],
      }),
    JSON_HEADERS,
  ],
];

const sentHeaders = () => fetchMock.mock.calls[0][1].headers;

describe("apiHeaders", () => {
  it("returns the base headers as they are while telemetry is on", () => {
    expect(apiHeaders()).toBeUndefined();
    expect(apiHeaders(JSON_HEADERS)).toEqual(JSON_HEADERS);
  });

  it("adds the off header when the user opted out, and keeps the base", () => {
    writeStoredTelemetry(false);
    expect(apiHeaders()).toEqual(OFF);
    expect(apiHeaders(JSON_HEADERS)).toEqual({ ...JSON_HEADERS, ...OFF });
  });
});

describe.each(CLIENTS)("%s", (_name, call, base) => {
  it("sends no telemetry header while telemetry is on", async () => {
    await call().catch(() => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentHeaders()).toEqual(base);
    expect(JSON.stringify(sentHeaders() ?? {})).not.toMatch(/telemetry/i);
  });

  it("sends X-Cassette-Telemetry: off after the user opts out", async () => {
    writeStoredTelemetry(false);
    await call().catch(() => {});
    expect(sentHeaders()).toEqual({ ...base, ...OFF });
  });

  it("sends it with Global Privacy Control", async () => {
    setPrivacySignals({ gpc: true });
    await call().catch(() => {});
    expect(sentHeaders()).toEqual({ ...base, ...OFF });
  });

  it("sends it with Do Not Track", async () => {
    setPrivacySignals({ dnt: "1" });
    await call().catch(() => {});
    expect(sentHeaders()).toEqual({ ...base, ...OFF });
  });
});
