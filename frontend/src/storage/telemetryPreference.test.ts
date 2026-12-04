import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacySignals, setPrivacySignals } from "../test/privacySignals";
import {
  TELEMETRY_STORAGE_KEY,
  hasBrowserPrivacySignal,
  isTelemetryEnabled,
  isTelemetryOptedOut,
  readStoredTelemetry,
  writeStoredTelemetry,
} from "./telemetryPreference";

beforeEach(() => {
  window.localStorage.clear();
  // The test build turns telemetry off. These tests need the real rule.
  vi.stubEnv("MODE", "development");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  clearPrivacySignals();
});

describe("the stored telemetry preference", () => {
  it("uses the documented key", () => {
    expect(TELEMETRY_STORAGE_KEY).toBe("mixtape:telemetry");
  });

  it("is on when nothing was stored", () => {
    expect(readStoredTelemetry()).toBe(true);
  });

  it("reads back what was written", () => {
    writeStoredTelemetry(false);
    expect(window.localStorage.getItem("mixtape:telemetry")).toBe("0");
    expect(readStoredTelemetry()).toBe(false);
    writeStoredTelemetry(true);
    expect(window.localStorage.getItem("mixtape:telemetry")).toBe("1");
    expect(readStoredTelemetry()).toBe(true);
  });

  it.each([["an empty string", ""], ["text", "off"], ["false", "false"], ["a number", "2"], ["JSON", '{"a":0}']])(
    "reads %s as the default, on",
    (_name, raw) => {
      window.localStorage.setItem("mixtape:telemetry", raw);
      expect(readStoredTelemetry()).toBe(true);
    },
  );

  it("reads as on when localStorage cannot be read", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(readStoredTelemetry()).toBe(true);
  });

  it("does not throw when localStorage cannot be written", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(() => writeStoredTelemetry(false)).not.toThrow();
  });
});

describe("isTelemetryEnabled", () => {
  it("is on by default", () => {
    expect(isTelemetryEnabled()).toBe(true);
    expect(isTelemetryOptedOut()).toBe(false);
  });

  it("is off when the user turned it off", () => {
    writeStoredTelemetry(false);
    expect(isTelemetryEnabled()).toBe(false);
    expect(isTelemetryOptedOut()).toBe(true);
  });

  it("is off with Global Privacy Control, whatever was stored", () => {
    writeStoredTelemetry(true);
    setPrivacySignals({ gpc: true });
    expect(hasBrowserPrivacySignal()).toBe(true);
    expect(isTelemetryEnabled()).toBe(false);
    expect(isTelemetryOptedOut()).toBe(true);
  });

  it("is off with Do Not Track set to 1, whatever was stored", () => {
    writeStoredTelemetry(true);
    setPrivacySignals({ dnt: "1" });
    expect(hasBrowserPrivacySignal()).toBe(true);
    expect(isTelemetryEnabled()).toBe(false);
  });

  it("ignores the signals when they are not set", () => {
    setPrivacySignals({ gpc: false, dnt: "0" });
    expect(hasBrowserPrivacySignal()).toBe(false);
    setPrivacySignals({ dnt: null });
    expect(isTelemetryEnabled()).toBe(true);
  });

  it("is off in the test build, but not opted out", () => {
    vi.stubEnv("MODE", "test");
    expect(isTelemetryEnabled()).toBe(false);
    expect(isTelemetryOptedOut()).toBe(false);
  });
});
