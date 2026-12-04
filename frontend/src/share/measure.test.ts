import { describe, expect, it } from "vitest";
import {
  BASE,
  CONTACT,
  designWithText,
  largestTapeUnder,
  smallestTapeFrom,
  tapeWith,
} from "../test/shareTapes";
import { SHARE_WARNING_RATIO, measureShare, shareOverageHint, shareSizeState } from "./measure";
import { NFC_MAX_URL_BYTES, urlByteLength } from "./nfc";
import { MAX_SHARE_URL_LENGTH, encodeShareUrl } from "./payload";

describe("measureShare", () => {
  it("reports the length of the share URL, the limit and that it fits", () => {
    const tape = tapeWith(3);
    const encoded = encodeShareUrl(tape, undefined, BASE);
    if (!encoded.ok) throw new Error("the test tape must fit");
    const measure = measureShare(tape, undefined, BASE);
    expect(measure).toEqual({
      length: encoded.length,
      limit: 1000,
      ok: true,
      nfcBytes: urlByteLength(encoded.url),
      nfcOk: true,
    });
    expect(measure.limit).toBe(MAX_SHARE_URL_LENGTH);
  });

  it("counts the contact", () => {
    const without = measureShare(tapeWith(3), undefined, BASE);
    const withContact = measureShare(tapeWith(3), CONTACT, BASE);
    expect(withContact.length).toBeGreaterThan(without.length);
    expect(withContact.length).toBe(
      (() => {
        const result = encodeShareUrl(tapeWith(3), CONTACT, BASE);
        if (!result.ok) throw new Error("must fit");
        return result.length;
      })(),
    );
  });

  it("measures a tape that is too big, which has no URL, with the length the encoder reports", () => {
    const tape = tapeWith(largestTapeUnder(MAX_SHARE_URL_LENGTH) + 5);
    const encoded = encodeShareUrl(tape, undefined, BASE);
    if (encoded.ok || encoded.reason !== "too_large") throw new Error("the test tape must be too big");
    const measure = measureShare(tape, undefined, BASE);
    expect(measure.ok).toBe(false);
    expect(measure.length).toBe(encoded.length);
    expect(measure.length).toBeGreaterThan(MAX_SHARE_URL_LENGTH);
  });

  it("is ok at exactly the limit and not at one past it", () => {
    const count = largestTapeUnder(MAX_SHARE_URL_LENGTH);
    const fits = measureShare(tapeWith(count), undefined, BASE);
    expect(fits.ok).toBe(fits.length <= MAX_SHARE_URL_LENGTH);
    expect(fits.ok).toBe(true);
    expect(measureShare(tapeWith(count + 1), undefined, BASE).ok).toBe(false);
  });

  it("leaves an invalid contact out, as the Share panel asks for a fix first", () => {
    const invalid = { fn: "", email: "not an email" };
    expect(measureShare(tapeWith(3), invalid as never, BASE)).toEqual(
      measureShare(tapeWith(3), undefined, BASE),
    );
  });

  it("measures the NFC bytes against the tag capacity", () => {
    const small = measureShare(tapeWith(2), undefined, BASE);
    expect(small.nfcBytes).toBe(small.length);
    expect(small.nfcOk).toBe(true);

    // Over 868 bytes, still under 1000 characters: a link that fits, on a tag that does not.
    const middle = measureShare(tapeWith(smallestTapeFrom(NFC_MAX_URL_BYTES + 1)), undefined, BASE);
    expect(middle.length).toBeGreaterThan(NFC_MAX_URL_BYTES);
    expect(middle.length).toBeLessThanOrEqual(MAX_SHARE_URL_LENGTH);
    expect(middle.ok).toBe(true);
    expect(middle.nfcOk).toBe(false);
  });

  it("counts the bytes of a base address with non-ASCII characters", () => {
    const base = "https://mixtape.test/ñandú/";
    const measure = measureShare(tapeWith(2), undefined, base);
    const encoded = encodeShareUrl(tapeWith(2), undefined, base);
    if (!encoded.ok) throw new Error("must fit");
    expect(measure.length).toBe(encoded.length);
    expect(measure.nfcBytes).toBe(urlByteLength(encoded.url));
    expect(measure.nfcBytes).toBeGreaterThan(measure.length);
  });
});

describe("shareSizeState", () => {
  const state = (length: number) => shareSizeState({ length, limit: 1000 });

  it("is ok below 85% of the limit", () => {
    expect(state(0)).toBe("ok");
    expect(state(742)).toBe("ok");
    expect(state(849)).toBe("ok");
  });

  it("warns from 85% of the limit up to the limit", () => {
    expect(SHARE_WARNING_RATIO).toBe(0.85);
    expect(state(850)).toBe("warning");
    expect(state(999)).toBe("warning");
    expect(state(1000)).toBe("warning");
  });

  it("is over past the limit", () => {
    expect(state(1001)).toBe("over");
    expect(state(5000)).toBe("over");
  });

  it("agrees with a measured tape", () => {
    const warning = measureShare(tapeWith(smallestTapeFrom(850)), undefined, BASE);
    expect(shareSizeState(warning)).toBe("warning");
    const over = measureShare(tapeWith(smallestTapeFrom(1001)), undefined, BASE);
    expect(shareSizeState(over)).toBe("over");
  });
});

describe("shareOverageHint", () => {
  // A tape that fits with room for a few dozen characters, so one extra part decides.
  const nearFull = largestTapeUnder(940);
  const fits = (tape: ReturnType<typeof tapeWith>, contact?: typeof CONTACT) =>
    measureShare(tape, contact, BASE).ok;

  it("is null when the tape fits", () => {
    expect(shareOverageHint(tapeWith(nearFull), undefined, BASE)).toBeNull();
  });

  it("names the contact when removing it is enough", () => {
    const tape = tapeWith(nearFull);
    expect(fits(tape)).toBe(true);
    expect(fits(tape, CONTACT)).toBe(false);
    expect(shareOverageHint(tape, CONTACT, BASE)).toBe("contact");
  });

  it("names the labels when clearing their text is enough", () => {
    const tape = tapeWith(nearFull, designWithText());
    expect(fits(tape)).toBe(false);
    expect(fits(tapeWith(nearFull))).toBe(true);
    expect(shareOverageHint(tape, undefined, BASE)).toBe("labels");
  });

  it("asks for both when neither is enough alone", () => {
    const tape = tapeWith(nearFull, designWithText());
    expect(fits(tape, CONTACT)).toBe(false);
    expect(fits(tapeWith(nearFull, designWithText()), undefined)).toBe(false);
    expect(fits(tapeWith(nearFull), CONTACT)).toBe(false);
    expect(shareOverageHint(tape, CONTACT, BASE)).toBe("contact_and_labels");
  });

  it("names the tracks when the tape is too big even without contact and label text", () => {
    const tape = tapeWith(largestTapeUnder(MAX_SHARE_URL_LENGTH) + 8, designWithText());
    expect(shareOverageHint(tape, CONTACT, BASE)).toBe("tracks");
    expect(shareOverageHint(tape, undefined, BASE)).toBe("tracks");
  });

  it("names the part that saves more when either would be enough", () => {
    // Size a tape so that the contact or the label text fits alone, but not both together.
    const cost = (extra: { contact?: typeof CONTACT; text?: boolean }) =>
      measureShare(tapeWith(40, extra.text ? designWithText() : undefined), extra.contact, BASE).length -
      measureShare(tapeWith(40), undefined, BASE).length;
    const contactCost = cost({ contact: CONTACT });
    const textCost = cost({ text: true });
    const count = largestTapeUnder(MAX_SHARE_URL_LENGTH - Math.max(contactCost, textCost) - 3);
    const tape = tapeWith(count, designWithText());

    // Preconditions: too big as it is, and each removal alone is enough.
    expect(measureShare(tape, CONTACT, BASE).ok).toBe(false);
    expect(measureShare(tape, undefined, BASE).ok).toBe(true);
    expect(measureShare(tapeWith(count), CONTACT, BASE).ok).toBe(true);

    const expected = contactCost >= textCost ? "contact" : "labels";
    expect(shareOverageHint(tape, CONTACT, BASE)).toBe(expected);
  });
});
