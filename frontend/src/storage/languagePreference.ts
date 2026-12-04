import { parseLanguageSelection } from "../domain/language";
import type { LanguageCode } from "../types/sideB";

export const SIDE_B_LANGUAGES_STORAGE_KEY = "mixtape:sideBLanguages";

/**
 * The last used Side B language selection, kept in `localStorage` as a JSON array of codes. It is
 * the default for a new tape. It is validated on read: a missing, malformed or invalid value (an
 * unknown or repeated code, not an array) reads as "any language", an empty list. A browser
 * without `localStorage`, or with it blocked, also reads as "any language".
 */
export function readStoredSideBLanguages(): LanguageCode[] {
  try {
    const raw = window.localStorage.getItem(SIDE_B_LANGUAGES_STORAGE_KEY);
    if (raw === null) return [];
    return parseLanguageSelection(JSON.parse(raw)) ?? [];
  } catch {
    return [];
  }
}

export function writeStoredSideBLanguages(languages: readonly LanguageCode[]): void {
  try {
    window.localStorage.setItem(SIDE_B_LANGUAGES_STORAGE_KEY, JSON.stringify(languages));
  } catch {
    // The choice lasts for this visit only.
  }
}
