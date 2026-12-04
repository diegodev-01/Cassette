import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../config";
import { clearPrivacySignals, setPrivacySignals } from "../test/privacySignals";
import { writeStoredTelemetry } from "../storage/telemetryPreference";
import {
  THROTTLE_MAX_EVENTS,
  THROTTLE_WINDOW_MS,
  reportEvent,
  reportTapeShared,
  reportTrackPlayed,
  resetTelemetryThrottle,
  type TrackPlayedInput,
} from "./telemetry";

// The setup file mocks this module for every other test. These tests need the real one.
vi.unmock("./telemetry");

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.localStorage.clear();
  // The test build turns telemetry off. These tests need the real rule.
  vi.stubEnv("MODE", "development");
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ accepted: true }), { status: 202 }));
  vi.stubGlobal("fetch", fetchMock);
  resetTelemetryThrottle();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  clearPrivacySignals();
});

const PLAYED: TrackPlayedInput = {
  track_id: "dz_123",
  side: "B",
  origin: "live",
  intent: "PLOT_TWIST",
  language: "es",
  preview: true,
};

const SHARED = {
  method: "copy_bar",
  format: "C-90",
  side_a_count: 5,
  side_b_count: 4,
  languages: ["en", "es"],
} as const;

describe("reportEvent", () => {
  it("posts the exact track_played body to /telemetry with keepalive", () => {
    reportTrackPlayed(PLAYED);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${config.apiBaseUrl}/telemetry`);
    expect(init.method).toBe("POST");
    expect(init.keepalive).toBe(true);
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body)).toEqual({
      event: "track_played",
      track_id: "dz_123",
      side: "B",
      origin: "live",
      intent: "PLOT_TWIST",
      language: "es",
      preview: true,
    });
  });

  it("sends nulls for a Side A track", () => {
    reportTrackPlayed({ ...PLAYED, side: "A", origin: null, intent: null, language: null, preview: false });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      event: "track_played",
      track_id: "dz_123",
      side: "A",
      origin: null,
      intent: null,
      language: null,
      preview: false,
    });
  });

  it("posts the exact tape_shared body", () => {
    reportTapeShared({ ...SHARED, languages: [...SHARED.languages] });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      event: "tape_shared",
      method: "copy_bar",
      format: "C-90",
      side_a_count: 5,
      side_b_count: 4,
      languages: ["en", "es"],
    });
  });

  it("keeps anything else out of the body, even when a caller passes more", () => {
    reportEvent({
      event: "track_played",
      ...PLAYED,
      title: "Secret song",
      artist: "Someone",
      url: "https://cdn.test/a.mp3",
      contact: "me@example.com",
    } as never);
    reportEvent({
      event: "tape_shared",
      ...SHARED,
      languages: [...SHARED.languages],
      link: "https://app.test/#t=abc",
      email: "me@example.com",
    } as never);

    for (const [, init] of fetchMock.mock.calls) {
      const body = JSON.parse(init.body);
      expect(Object.keys(body)).not.toEqual(
        expect.arrayContaining(["title", "artist", "url", "contact", "link", "email"]),
      );
      expect(init.body).not.toMatch(/Secret|Someone|cdn\.test|example\.com|app\.test/);
    }
    expect(Object.keys(JSON.parse(fetchMock.mock.calls[0][1].body)).sort()).toEqual(
      ["event", "intent", "language", "origin", "preview", "side", "track_id"],
    );
    expect(Object.keys(JSON.parse(fetchMock.mock.calls[1][1].body)).sort()).toEqual(
      ["event", "format", "languages", "method", "side_a_count", "side_b_count"],
    );
  });

  it("drops a track_played whose track_id the backend would refuse", () => {
    reportTrackPlayed({ ...PLAYED, track_id: "not an id" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns nothing, so a caller cannot wait on it", () => {
    expect(reportTrackPlayed(PLAYED)).toBeUndefined();
  });

  describe("never throws", () => {
    it("when the request fails", async () => {
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
      const unhandled = vi.fn();
      process.on("unhandledRejection", unhandled);
      expect(() => reportTrackPlayed(PLAYED)).not.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 0));
      process.off("unhandledRejection", unhandled);
      expect(unhandled).not.toHaveBeenCalled();
    });

    it("when fetch throws at once", () => {
      fetchMock.mockImplementation(() => {
        throw new TypeError("fetch is blocked");
      });
      expect(() => reportTrackPlayed(PLAYED)).not.toThrow();
    });

    it("when fetch does not exist", () => {
      vi.stubGlobal("fetch", undefined);
      expect(() => reportTrackPlayed(PLAYED)).not.toThrow();
    });

    it("when the backend answers 429", async () => {
      fetchMock.mockResolvedValue(new Response("{}", { status: 429 }));
      expect(() => reportTrackPlayed(PLAYED)).not.toThrow();
      await Promise.resolve();
    });
  });

  describe("when it is off", () => {
    it("sends nothing when the user turned it off", () => {
      writeStoredTelemetry(false);
      reportTrackPlayed(PLAYED);
      reportTapeShared({ ...SHARED, languages: [] });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("sends nothing with Global Privacy Control", () => {
      setPrivacySignals({ gpc: true });
      reportTrackPlayed(PLAYED);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("sends nothing with Do Not Track", () => {
      setPrivacySignals({ dnt: "1" });
      reportTrackPlayed(PLAYED);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("sends nothing in the test build", () => {
      vi.stubEnv("MODE", "test");
      reportTrackPlayed(PLAYED);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("does not count dropped events against the throttle", () => {
      writeStoredTelemetry(false);
      for (let i = 0; i < THROTTLE_MAX_EVENTS + 5; i += 1) reportTrackPlayed(PLAYED);
      writeStoredTelemetry(true);
      reportTrackPlayed(PLAYED);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("the throttle", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it("lets 30 events through in a minute and drops the rest", () => {
      for (let i = 0; i < THROTTLE_MAX_EVENTS + 10; i += 1) reportTrackPlayed(PLAYED);
      expect(fetchMock).toHaveBeenCalledTimes(THROTTLE_MAX_EVENTS);
    });

    it("lets events through again once the minute has passed", () => {
      for (let i = 0; i < THROTTLE_MAX_EVENTS; i += 1) reportTrackPlayed(PLAYED);
      reportTrackPlayed(PLAYED);
      expect(fetchMock).toHaveBeenCalledTimes(THROTTLE_MAX_EVENTS);

      vi.advanceTimersByTime(THROTTLE_WINDOW_MS);
      reportTrackPlayed(PLAYED);
      expect(fetchMock).toHaveBeenCalledTimes(THROTTLE_MAX_EVENTS + 1);
    });

    it("counts a window that slides, not one that resets", () => {
      for (let i = 0; i < 20; i += 1) reportTrackPlayed(PLAYED);
      vi.advanceTimersByTime(THROTTLE_WINDOW_MS / 2);
      for (let i = 0; i < 20; i += 1) reportTrackPlayed(PLAYED);
      expect(fetchMock).toHaveBeenCalledTimes(THROTTLE_MAX_EVENTS);

      vi.advanceTimersByTime(THROTTLE_WINDOW_MS / 2);
      for (let i = 0; i < 20; i += 1) reportTrackPlayed(PLAYED);
      expect(fetchMock).toHaveBeenCalledTimes(THROTTLE_MAX_EVENTS + 20);
    });
  });
});
