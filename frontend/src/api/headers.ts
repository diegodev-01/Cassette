import { isTelemetryOptedOut } from "../storage/telemetryPreference";

export const TELEMETRY_OFF_HEADER = "X-Cassette-Telemetry";

/**
 * The headers for a call to the backend: `base`, plus `X-Cassette-Telemetry: off` when the user or
 * the browser opted out of telemetry. The backend then skips the events it records itself
 * (`side_b_generated`, `track_replaced`). With telemetry on it adds nothing, and returns `base`
 * as it is (`undefined` when there is none).
 *
 * A custom header makes a cross-origin request need a CORS preflight, which a plain GET does not.
 * Only opted-out users pay for it, and the backend's CORS setup allows all headers.
 */
export function apiHeaders(base?: Record<string, string>): Record<string, string> | undefined {
  if (!isTelemetryOptedOut()) return base;
  return { ...base, [TELEMETRY_OFF_HEADER]: "off" };
}
