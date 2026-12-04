import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SIDE_B_LANGUAGES_STORAGE_KEY,
  readStoredSideBLanguages,
  writeStoredSideBLanguages,
} from "./languagePreference";

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the remembered Side B languages", () => {
  it("uses the documented key", () => {
    expect(SIDE_B_LANGUAGES_STORAGE_KEY).toBe("mixtape:sideBLanguages");
  });

  it("is any language (empty) when nothing was stored", () => {
    expect(readStoredSideBLanguages()).toEqual([]);
  });

  it("reads back what was written, as a JSON array", () => {
    writeStoredSideBLanguages(["en", "es"]);
    expect(window.localStorage.getItem("mixtape:sideBLanguages")).toBe('["en","es"]');
    expect(readStoredSideBLanguages()).toEqual(["en", "es"]);
    writeStoredSideBLanguages([]);
    expect(readStoredSideBLanguages()).toEqual([]);
  });

  it("puts a stored selection in display order", () => {
    window.localStorage.setItem("mixtape:sideBLanguages", '["es","en"]');
    expect(readStoredSideBLanguages()).toEqual(["en", "es"]);
  });

  it.each([
    ["malformed JSON", "{not json"],
    ["a string", '"es"'],
    ["an object", '{"0":"es"}'],
    ["null", "null"],
    ["an unknown code", '["es","xx"]'],
    ["a repeated code", '["es","es"]'],
    ["a number inside", '["es",3]'],
    ["more than 12 codes", JSON.stringify(["en", "es", "pt", "fr", "it", "de", "ja", "ko", "zh", "ru", "ar", "hi", "en"])],
    ["an empty string", ""],
  ])("reads %s as any language", (_name, raw) => {
    window.localStorage.setItem("mixtape:sideBLanguages", raw);
    expect(readStoredSideBLanguages()).toEqual([]);
  });

  it("falls back to any language when localStorage cannot be read", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(readStoredSideBLanguages()).toEqual([]);
  });

  it("does not throw when localStorage cannot be written", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(() => writeStoredSideBLanguages(["es"])).not.toThrow();
  });
});
