import { describe, expect, it } from "vitest";
import { CONTACT_LIMITS, contactFromForm, validateContact } from "./contact";

describe("validateContact", () => {
  it("has the documented limits", () => {
    expect(CONTACT_LIMITS).toEqual({ fn: 60, email: 100, tel: 30 });
  });

  it("sanitizes each field: NFC, control and bidi characters, spaces", () => {
    const result = validateContact({
      fn: "  Jose\u0301 \u202E\u0000 García\n",
      email: "\u200Fana@example.com ",
      tel: " +34\t600  123 ",
    });
    expect(result).toEqual({
      ok: true,
      contact: { fn: "Jos\u00e9 García", email: "ana@example.com", tel: "+34 600 123" },
    });
  });

  it("copies only the known keys", () => {
    const result = validateContact({ fn: "Ana", note: "x", url: "https://evil.test" });
    expect(result).toEqual({ ok: true, contact: { fn: "Ana" } });
  });

  it("reports which field is wrong", () => {
    expect(validateContact({ fn: "" })).toMatchObject({ ok: false, error: { field: "fn" } });
    expect(validateContact({ fn: "Ana", email: "nope" })).toMatchObject({
      ok: false,
      error: { field: "email", message: "Enter a valid email address." },
    });
    expect(validateContact({ fn: "Ana", tel: "abc" })).toMatchObject({
      ok: false,
      error: { field: "tel", message: "Enter a valid phone number." },
    });
    expect(validateContact({ fn: "n".repeat(61) })).toMatchObject({
      ok: false,
      error: { field: "fn", message: "Name can have at most 60 characters." },
    });
  });

  it("does not cut an over-long value", () => {
    expect(validateContact({ fn: "Ana", email: `${"a".repeat(120)}@b.co` })).toMatchObject({ ok: false });
  });

  it.each(["ana@example.com", "a.b+tag@sub.example.co.uk", "x@y.z"])("accepts the email %s", (email) => {
    expect(validateContact({ fn: "Ana", email })).toMatchObject({ ok: true });
  });

  it.each(["", " ", "a@", "@b.co", "a@b", "a b@c.co", "a@b.co,d@e.co", "a@b.co;x", "<a@b.co>", "a@b..", '"a"@b.co'])(
    "rejects the email %j when it is not empty",
    (email) => {
      const result = validateContact({ fn: "Ana", email });
      // Empty text means "no email". Everything else must have the shape.
      expect(result.ok).toBe(email.trim() === "");
    },
  );

  it.each(["600123456", "+34 600 123 456", "(555) 010-9999", "555.010.9999", "123"])("accepts the phone %s", (tel) => {
    expect(validateContact({ fn: "Ana", tel })).toMatchObject({ ok: true });
  });

  it.each(["12", "+", "abc", "600-ABC-1234", "++34600", "tel:600123456", "600 123 456 ext 5"])(
    "rejects the phone %s",
    (tel) => {
      expect(validateContact({ fn: "Ana", tel })).toMatchObject({ ok: false, error: { field: "tel" } });
    },
  );
});

describe("contactFromForm", () => {
  it("means no contact when every field is empty", () => {
    expect(contactFromForm({ fn: "", email: "  ", tel: "" })).toEqual({ ok: true, contact: null });
  });

  it("checks the form like a payload", () => {
    expect(contactFromForm({ fn: "Ana", email: "ana@example.com", tel: "" })).toEqual({
      ok: true,
      contact: { fn: "Ana", email: "ana@example.com" },
    });
    expect(contactFromForm({ fn: "", email: "ana@example.com", tel: "" })).toMatchObject({
      ok: false,
      error: { field: "fn" },
    });
  });
});
