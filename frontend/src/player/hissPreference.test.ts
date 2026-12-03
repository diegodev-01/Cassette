import { afterEach, describe, expect, it, vi } from "vitest";
import { HISS_STORAGE_KEY, localStorageHiss } from "./hissPreference";

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("localStorageHiss", () => {
  it("is off when nothing is saved", () => {
    expect(localStorageHiss().load()).toBe(false);
  });

  it("saves and reads back a boolean under one key", () => {
    const store = localStorageHiss();
    store.save(true);
    expect(window.localStorage.getItem(HISS_STORAGE_KEY)).toBe("1");
    expect(store.load()).toBe(true);
    store.save(false);
    expect(window.localStorage.getItem(HISS_STORAGE_KEY)).toBe("0");
    expect(store.load()).toBe(false);
    expect(window.localStorage).toHaveLength(1);
  });

  it("treats any other stored value as off", () => {
    window.localStorage.setItem(HISS_STORAGE_KEY, "yes");
    expect(localStorageHiss().load()).toBe(false);
  });

  it("does not throw when localStorage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const store = localStorageHiss();
    expect(store.load()).toBe(false);
    expect(() => store.save(true)).not.toThrow();
  });
});
