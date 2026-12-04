export const TELEMETRY_STORAGE_KEY = "mixtape:telemetry";

/**
 * The anonymous usage data preference in `localStorage`: `"0"` for off and `"1"` for on. It is
 * on by default (opt-out). Any other stored value is not a choice the user made, so it reads as
 * the default. A browser without `localStorage`, or with it blocked, also reads as on.
 */
export function readStoredTelemetry(): boolean {
  try {
    return window.localStorage.getItem(TELEMETRY_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function writeStoredTelemetry(enabled: boolean): void {
  try {
    window.localStorage.setItem(TELEMETRY_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // The choice lasts for this visit only.
  }
}

/**
 * True when the browser asks not to be tracked: Global Privacy Control or Do Not Track. This
 * wins over the stored choice, and the switch cannot override it.
 */
export function hasBrowserPrivacySignal(): boolean {
  if (typeof navigator === "undefined") return false;
  const { globalPrivacyControl } = navigator as Navigator & { globalPrivacyControl?: boolean };
  return globalPrivacyControl === true || navigator.doNotTrack === "1";
}

/** The user, or the browser, said no. This is what the `X-Cassette-Telemetry: off` header reports. */
export function isTelemetryOptedOut(): boolean {
  return hasBrowserPrivacySignal() || !readStoredTelemetry();
}

/**
 * Whether the client may send events. False when opted out, and always false in the test build
 * (`MODE === "test"`), so no test posts by accident. The telemetry unit tests turn that rule off
 * with `vi.stubEnv("MODE", "development")`.
 */
export function isTelemetryEnabled(): boolean {
  return import.meta.env.MODE !== "test" && !isTelemetryOptedOut();
}
