import type { SideBOrigin } from "../types/sideB";

/**
 * Reads an `origin` from untrusted data (an API body or a saved tape). `"live"` is kept, and the
 * legacy `"discovery"` (an older backend, or a tape saved before live-first Side B) is `"live"`.
 * A missing, unknown or malformed value is `"catalog"`, so older backends and older tapes still
 * work.
 */
export function parseOrigin(value: unknown): SideBOrigin {
  return value === "live" || value === "discovery" ? "live" : "catalog";
}
