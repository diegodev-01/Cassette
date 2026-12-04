import { LANGUAGES, languageLabel, languageSummary, toggleLanguage } from "../domain/language";
import type { LanguageCode } from "../types/sideB";

interface LanguageSelectorProps {
  /** The selected languages. Empty means "Any language". */
  selected: readonly LanguageCode[];
  onChange: (languages: LanguageCode[]) => void;
  /** Id of a hint that describes the group (for screen readers). */
  describedBy?: string;
}

const CHECKBOX_LABEL =
  "flex w-fit cursor-pointer items-center gap-2 font-mono text-sm text-ink has-[:checked]:text-accent";

/**
 * The languages Side B may use, as a collapsible group of native checkboxes. The summary shows the
 * selection ("Languages: Any" or "Languages: English, Español"). Selecting a language unchecks
 * "Any language", unchecking the last one checks it again, and checking it clears the others.
 */
export function LanguageSelector({ selected, onChange, describedBy }: LanguageSelectorProps) {
  const any = selected.length === 0;
  return (
    <details className="ui-well px-3 py-2">
      <summary className="w-fit cursor-pointer font-mono text-sm text-ink-soft">
        {languageSummary(selected)}
      </summary>
      <fieldset aria-describedby={describedBy} className="mt-2 flex flex-col gap-2">
        <legend className="font-mono text-sm text-ink-muted">Languages</legend>
        <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
          <label className={CHECKBOX_LABEL}>
            <input
              type="checkbox"
              name="side-b-language"
              value="any"
              checked={any}
              // Unchecking "Any" while it is the only choice would leave nothing: it stays.
              onChange={() => {
                if (!any) onChange([]);
              }}
            />
            Any language
          </label>
          {LANGUAGES.map(({ code }) => (
            <label key={code} className={CHECKBOX_LABEL}>
              <input
                type="checkbox"
                name="side-b-language"
                value={code}
                checked={selected.includes(code)}
                onChange={() => onChange(toggleLanguage(selected, code))}
              />
              {languageLabel(code)}
            </label>
          ))}
        </div>
      </fieldset>
    </details>
  );
}
