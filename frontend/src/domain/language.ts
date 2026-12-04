import type { LanguageCode } from "../types/sideB";

/**
 * The languages Side B can be restricted to, in display order. `native` is the language's own name
 * and `english` its English name, which is the accessible name of a language chip.
 */
export const LANGUAGES: readonly { code: LanguageCode; native: string; english: string }[] = [
  { code: "en", native: "English", english: "English" },
  { code: "es", native: "Español", english: "Spanish" },
  { code: "pt", native: "Português", english: "Portuguese" },
  { code: "fr", native: "Français", english: "French" },
  { code: "it", native: "Italiano", english: "Italian" },
  { code: "de", native: "Deutsch", english: "German" },
  { code: "ja", native: "日本語", english: "Japanese" },
  { code: "ko", native: "한국어", english: "Korean" },
  { code: "zh", native: "中文", english: "Chinese" },
  { code: "ru", native: "Русский", english: "Russian" },
  { code: "ar", native: "العربية", english: "Arabic" },
  { code: "hi", native: "हिन्दी", english: "Hindi" },
];

export const LANGUAGE_CODES: readonly LanguageCode[] = LANGUAGES.map((language) => language.code);

/** The languages written in Latin script, as in the backend. */
const LATIN_SCRIPT: ReadonlySet<LanguageCode> = new Set(["en", "es", "pt", "fr", "it", "de"]);

export function isLanguageCode(value: unknown): value is LanguageCode {
  return typeof value === "string" && (LANGUAGE_CODES as readonly string[]).includes(value);
}

/** A code, or `null` for anything else (missing, unsupported, malformed). */
export function parseLanguage(value: unknown): LanguageCode | null {
  return isLanguageCode(value) ? value : null;
}

/**
 * Reads a saved selection. Only an array of distinct supported codes counts: anything else
 * (not an array, an unknown or repeated code, more than 12 items) is `null`. The result is in
 * display order.
 */
export function parseLanguageSelection(value: unknown): LanguageCode[] | null {
  if (!Array.isArray(value) || value.length > LANGUAGES.length) return null;
  if (!value.every(isLanguageCode) || new Set(value).size !== value.length) return null;
  return normalizeLanguages(value);
}

/** The codes without repeats, in display order. */
export function normalizeLanguages(codes: Iterable<LanguageCode>): LanguageCode[] {
  const wanted = new Set(codes);
  return LANGUAGE_CODES.filter((code) => wanted.has(code));
}

/** `Español (Spanish)`, or just `English`. The label of a checkbox. */
export function languageLabel(code: LanguageCode): string {
  const { native, english } = LANGUAGES.find((language) => language.code === code)!;
  return native === english ? native : `${native} (${english})`;
}

/** The English name of a language: the accessible name of its chip. */
export function languageName(code: LanguageCode): string {
  return LANGUAGES.find((language) => language.code === code)!.english;
}

/** `Languages: Any` or `Languages: English, Español`. */
export function languageSummary(selected: readonly LanguageCode[]): string {
  if (selected.length === 0) return "Languages: Any";
  const names = LANGUAGES.filter((language) => selected.includes(language.code)).map(
    (language) => language.native,
  );
  return `Languages: ${names.join(", ")}`;
}

/**
 * The selection after the user toggles `code`. Selecting a language drops "Any" (an empty
 * selection), and unselecting the last one brings it back.
 */
export function toggleLanguage(selected: readonly LanguageCode[], code: LanguageCode): LanguageCode[] {
  return selected.includes(code)
    ? selected.filter((other) => other !== code)
    : normalizeLanguages([...selected, code]);
}

export type LanguageTier = "in" | "unknown" | "out";

/**
 * Where a detected language stands against a selection, as the backend decides it. Without a
 * selection nothing is `out`. `unknown` (no detected language) counts as `out` when the selection
 * has no Latin-script language.
 */
export function languageTier(
  language: LanguageCode | null | undefined,
  selected: readonly LanguageCode[],
): LanguageTier {
  if (selected.length === 0) return language ? "in" : "unknown";
  if (!language) return selected.some((code) => LATIN_SCRIPT.has(code)) ? "unknown" : "out";
  return selected.includes(language) ? "in" : "out";
}
