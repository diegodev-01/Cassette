import type { SideBOrigin } from "../types/sideB";

/**
 * Reads an `origin` from untrusted data (an API body or a saved tape). Only `"discovery"` is kept.
 * A missing, unknown or malformed value is `"catalog"`, so older backends and older tapes still
 * work.
 */
export function parseOrigin(value: unknown): SideBOrigin {
  return value === "discovery" ? "discovery" : "catalog";
}
