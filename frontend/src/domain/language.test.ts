import { describe, expect, it } from "vitest";
import {
  LANGUAGES,
  LANGUAGE_CODES,
  isLanguageCode,
  languageLabel,
  languageName,
  languageSummary,
  languageTier,
  normalizeLanguages,
  parseLanguage,
  parseLanguageSelection,
  toggleLanguage,
} from "./language";

describe("the supported languages", () => {
  it("are the 12 codes of the backend, in display order", () => {
    expect(LANGUAGE_CODES).toEqual([
      "en", "es", "pt", "fr", "it", "de", "ja", "ko", "zh", "ru", "ar", "hi",
    ]);
    expect(new Set(LANGUAGE_CODES).size).toBe(12);
  });

  it("have a native name and an English one", () => {
    for (const { native, english } of LANGUAGES) {
      expect(native).not.toBe("");
      expect(english).toMatch(/^[A-Z][a-z]+$/);
    }
  });

  it("are labelled with the native name and the English one in parentheses", () => {
    expect(languageLabel("es")).toBe("Español (Spanish)");
    expect(languageLabel("ja")).toBe("日本語 (Japanese)");
    expect(languageLabel("hi")).toBe("हिन्दी (Hindi)");
    // English is not repeated.
    expect(languageLabel("en")).toBe("English");
    expect(languageName("es")).toBe("Spanish");
    expect(languageName("en")).toBe("English");
  });
});

describe("reading codes and selections", () => {
  it("accepts only supported codes", () => {
    expect(isLanguageCode("es")).toBe(true);
    for (const bad of ["ES", "xx", "", "spa", null, undefined, 3, ["es"]]) {
      expect(isLanguageCode(bad)).toBe(false);
      expect(parseLanguage(bad)).toBeNull();
    }
    expect(parseLanguage("ko")).toBe("ko");
  });

  it("reads a selection of distinct supported codes, in display order", () => {
    expect(parseLanguageSelection([])).toEqual([]);
    expect(parseLanguageSelection(["es", "en"])).toEqual(["en", "es"]);
    expect(parseLanguageSelection(LANGUAGE_CODES)).toEqual(LANGUAGE_CODES);
  });

  it.each([
    ["not an array", "es"],
    ["null", null],
    ["an object", { 0: "es" }],
    ["an unknown code", ["es", "xx"]],
    ["a repeated code", ["es", "es"]],
    ["a non-string", ["es", 3]],
    ["more than 12", [...LANGUAGE_CODES, "en"]],
  ])("rejects %s", (_name, value) => {
    expect(parseLanguageSelection(value)).toBeNull();
  });

  it("normalizes to display order without repeats", () => {
    expect(normalizeLanguages(["hi", "en", "hi", "es"])).toEqual(["en", "es", "hi"]);
    expect(normalizeLanguages([])).toEqual([]);
  });
});

describe("toggling a language", () => {
  it("adds it in display order and removes it again", () => {
    expect(toggleLanguage([], "es")).toEqual(["es"]);
    expect(toggleLanguage(["es"], "en")).toEqual(["en", "es"]);
    expect(toggleLanguage(["en", "es"], "es")).toEqual(["en"]);
  });

  it("brings back 'any language' (an empty selection) when the last one is removed", () => {
    expect(toggleLanguage(["es"], "es")).toEqual([]);
  });

  it("does not modify its input", () => {
    const selected = ["es"] as const;
    toggleLanguage(selected, "en");
    expect(selected).toEqual(["es"]);
  });
});

describe("the summary", () => {
  it("says Any for an empty selection and lists native names otherwise", () => {
    expect(languageSummary([])).toBe("Languages: Any");
    expect(languageSummary(["es", "en"])).toBe("Languages: English, Español");
    expect(languageSummary(["ja"])).toBe("Languages: 日本語");
  });
});

describe("languageTier", () => {
  it("is in for a selected language and out for another one", () => {
    expect(languageTier("es", ["es"])).toBe("in");
    expect(languageTier("es", ["en", "es"])).toBe("in");
    expect(languageTier("fr", ["en", "es"])).toBe("out");
  });

  it("treats an unknown language as unknown when the selection has a Latin-script language", () => {
    expect(languageTier(null, ["es"])).toBe("unknown");
    expect(languageTier(undefined, ["ja", "de"])).toBe("unknown");
  });

  it("treats an unknown language as out when the selection has none", () => {
    expect(languageTier(null, ["ja"])).toBe("out");
    expect(languageTier(null, ["ja", "ko", "ru", "ar", "hi", "zh"])).toBe("out");
  });

  it("never gives out without a selection", () => {
    expect(languageTier("ja", [])).toBe("in");
    expect(languageTier(null, [])).toBe("unknown");
  });
});
