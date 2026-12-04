import { describe, expect, it } from "vitest";
import { makeTrack } from "../test/fixtures";
import { addRejectionMessage, formatBlockedMessage } from "./tapeMessages";

const long = [makeTrack({ duration_sec: 1900 })]; // 31:40, over C-60

describe("formatBlockedMessage", () => {
  it("names Side A when only Side A is over", () => {
    expect(formatBlockedMessage("C-60", long)).toBe("Side A is 31:40, over the 30:00 limit");
  });

  it("names Side B when only Side B is over", () => {
    expect(formatBlockedMessage("C-60", [], long)).toBe("Side B is 31:40, over the 30:00 limit");
  });

  it("names both sides when both are over", () => {
    expect(formatBlockedMessage("C-60", long, long)).toBe(
      "Side A is 31:40, over the 30:00 limit. Side B is 31:40, over the 30:00 limit",
    );
  });
});

describe("addRejectionMessage", () => {
  it("says a duplicate is already on the tape, whichever side it is on", () => {
    expect(addRejectionMessage("duplicate", 100)).toBe("Already on this tape");
  });

  it("says how much time is left when a track is too long", () => {
    expect(addRejectionMessage("over_capacity", 100)).toBe("Doesn't fit: only 01:40 left");
  });
});
