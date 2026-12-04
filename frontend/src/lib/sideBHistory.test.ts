import { describe, expect, it } from "vitest";
import { MAX_EXCLUDED_IDS, exclusionList, rememberIds } from "./sideBHistory";

const ids = (count: number, prefix = "dz_") => Array.from({ length: count }, (_, i) => `${prefix}${i}`);

describe("rememberIds", () => {
  it("puts new IDs in front of the history", () => {
    expect(rememberIds(["dz_3", "dz_4"], ["dz_1", "dz_2"])).toEqual(["dz_1", "dz_2", "dz_3", "dz_4"]);
  });

  it("moves a repeated ID to the front without duplicating it", () => {
    expect(rememberIds(["dz_1", "dz_2", "dz_3"], ["dz_3"])).toEqual(["dz_3", "dz_1", "dz_2"]);
  });

  it("keeps at most 300 IDs and drops the oldest", () => {
    const history = rememberIds(ids(MAX_EXCLUDED_IDS), ["it_new"]);
    expect(history).toHaveLength(MAX_EXCLUDED_IDS);
    expect(history[0]).toBe("it_new");
    expect(history).not.toContain(`dz_${MAX_EXCLUDED_IDS - 1}`);
  });

  it("does not change the history it is given", () => {
    const history = ["dz_1"];
    rememberIds(history, ["dz_2"]);
    expect(history).toEqual(["dz_1"]);
  });
});

describe("exclusionList", () => {
  it("lists the current Side B first, then the history", () => {
    expect(exclusionList(["dz_1", "dz_2"], ["dz_3", "dz_1", "dz_4"])).toEqual([
      "dz_1",
      "dz_2",
      "dz_3",
      "dz_4",
    ]);
  });

  it("is capped at 300 and keeps every current ID", () => {
    const current = ids(10, "it_");
    const list = exclusionList(current, ids(400));
    expect(list).toHaveLength(MAX_EXCLUDED_IDS);
    expect(list.slice(0, 10)).toEqual(current);
  });

  it("is empty with nothing to exclude", () => {
    expect(exclusionList([], [])).toEqual([]);
  });
});
