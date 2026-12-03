import type { HissStorage } from "./types";

export const HISS_STORAGE_KEY = "mixtape:hiss";

/**
 * The hiss preference in `localStorage`: `"1"` for on, anything else for off. It holds a boolean
 * and no user data. A browser without `localStorage` (or with it blocked) keeps the default, off.
 */
export function localStorageHiss(): HissStorage {
  return {
    load() {
      try {
        return window.localStorage.getItem(HISS_STORAGE_KEY) === "1";
      } catch {
        return false;
      }
    },
    save(enabled) {
      try {
        window.localStorage.setItem(HISS_STORAGE_KEY, enabled ? "1" : "0");
      } catch {
        // The preference lasts for this visit only.
      }
    },
  };
}
