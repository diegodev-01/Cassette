import { describe, expect, it } from "vitest";
import { isTrackId, sourceOfTrackId } from "./trackId";

describe("isTrackId", () => {
  it.each(["sc_9847123", "dz_3135556", "it_1234", "jm_a1", "au_Abc9", "sp_x", "ds_1"])(
    "accepts %s",
    (id) => expect(isTrackId(id)).toBe(true),
  );

  it.each([
    "",
    "dz_",
    "xx_123",
    "DZ_123",
    "dz-123",
    "dz_12 3",
    "dz_12_3",
    "dz_123\n",
    `dz_${"a".repeat(65)}`,
    42,
    null,
    undefined,
  ])("rejects %s", (id) => expect(isTrackId(id)).toBe(false));

  it("accepts a native id of exactly 64 characters", () => {
    expect(isTrackId(`dz_${"a".repeat(64)}`)).toBe(true);
  });
});

describe("sourceOfTrackId", () => {
  it("maps each prefix to its source", () => {
    expect(sourceOfTrackId("sc_1")).toBe("SoundCloud");
    expect(sourceOfTrackId("dz_1")).toBe("Deezer");
    expect(sourceOfTrackId("it_1")).toBe("iTunes");
    expect(sourceOfTrackId("ds_1")).toBe("Dataset");
  });

  it("returns null for an unknown prefix, including inherited property names", () => {
    expect(sourceOfTrackId("xx_1")).toBeNull();
    expect(sourceOfTrackId("constructor_1")).toBeNull();
  });
});
