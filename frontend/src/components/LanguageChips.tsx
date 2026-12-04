import { languageName, languageTier } from "../domain/language";
import type { LanguageCode } from "../types/sideB";

interface LanguageChipsProps {
  /** The detected language of the track, or `null`/absent when unknown. */
  language: LanguageCode | null | undefined;
  /** The languages Side B is restricted to. Empty means any language. */
  selected: readonly LanguageCode[];
}

/**
 * Small text chips for a Side B row. The first is the detected language as its code ("ES"), named
 * "Spanish" for screen readers. The second, "Other language", marks a track whose detected language
 * is not among the selected ones. A track of unknown language shows neither.
 */
export function LanguageChips({ language, selected }: LanguageChipsProps) {
  if (!language) return null;
  const other = languageTier(language, selected) === "out";
  return (
    <>
      <span
        role="img"
        aria-label={languageName(language)}
        className="ui-chip ml-1"
      >
        {language.toUpperCase()}
      </span>
      {other && (
        <span className="ui-chip ml-1 border-dashed">
          Other language
        </span>
      )}
    </>
  );
}
