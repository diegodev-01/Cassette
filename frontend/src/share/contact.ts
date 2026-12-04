/**
 * Optional contact data in a share payload. It is shown to the recipient only as text and can
 * be saved as a `.vcf`. Anyone who opens the link can read it, so the sharer UI warns about that.
 */
import { codePointLength, sanitizeText } from "../domain/design";

export interface Contact {
  /** Display name, required when a contact is present. */
  fn: string;
  email?: string;
  tel?: string;
}

/** Limits in Unicode code points. */
export const CONTACT_LIMITS = { fn: 60, email: 100, tel: 30 } as const;

export type ContactField = keyof typeof CONTACT_LIMITS;

export interface ContactError {
  field: ContactField;
  message: string;
}

export type ContactCheck =
  | { ok: true; contact: Contact | null }
  | { ok: false; error: ContactError };

// One "@", no spaces or list separators, and a domain of non-empty labels with at least one dot.
// A basic shape check only.
const EMAIL_SHAPE =
  /^[^\s@,;<>()[\]\\"]+@(?:[^\s@.,;<>()[\]\\"]+\.)+[^\s@.,;<>()[\]\\"]+$/u;
// Digits with the usual phone punctuation and an optional leading "+".
const TEL_SHAPE = /^\+?[0-9(][0-9 ().-]*$/;
const MIN_TEL_DIGITS = 3;

type FieldRead = { ok: true; value: string | undefined } | { ok: false; message: string };

const LABELS: Record<ContactField, string> = { fn: "Name", email: "Email", tel: "Phone" };

/**
 * Reads one field. `undefined` and `""` (or only whitespace) mean absent. Text longer than the
 * limit is rejected, not cut, because a shortened email or number would be wrong.
 */
function readField(value: unknown, field: ContactField): FieldRead {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (typeof value !== "string") return { ok: false, message: `${LABELS[field]} must be text.` };
  const max = CONTACT_LIMITS[field];
  const clean = sanitizeText(value, max + 1);
  if (codePointLength(clean) > max) {
    return { ok: false, message: `${LABELS[field]} can have at most ${max} characters.` };
  }
  return { ok: true, value: clean === "" ? undefined : clean };
}

function isEmail(value: string): boolean {
  return EMAIL_SHAPE.test(value);
}

function isTel(value: string): boolean {
  return TEL_SHAPE.test(value) && value.replace(/\D/g, "").length >= MIN_TEL_DIGITS;
}

/**
 * Checks a contact from untrusted input (a decoded payload or the share form). Every field goes
 * through `sanitizeText`. A contact needs a name. Email and phone are optional but must have a
 * plausible shape. Only the three known keys are copied. `contact: null` means "no contact".
 */
export function validateContact(input: unknown): ContactCheck {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, error: { field: "fn", message: "Contact info is not valid." } };
  }
  const source = input as Record<string, unknown>;
  const own = (key: ContactField): unknown => (Object.hasOwn(source, key) ? source[key] : undefined);

  const fn = readField(own("fn"), "fn");
  if (!fn.ok) return { ok: false, error: { field: "fn", message: fn.message } };
  const email = readField(own("email"), "email");
  if (!email.ok) return { ok: false, error: { field: "email", message: email.message } };
  const tel = readField(own("tel"), "tel");
  if (!tel.ok) return { ok: false, error: { field: "tel", message: tel.message } };

  if (fn.value === undefined) {
    return { ok: false, error: { field: "fn", message: "Add a name to share contact info." } };
  }
  if (email.value !== undefined && !isEmail(email.value)) {
    return { ok: false, error: { field: "email", message: "Enter a valid email address." } };
  }
  if (tel.value !== undefined && !isTel(tel.value)) {
    return { ok: false, error: { field: "tel", message: "Enter a valid phone number." } };
  }

  const contact: Contact = { fn: fn.value };
  if (email.value !== undefined) contact.email = email.value;
  if (tel.value !== undefined) contact.tel = tel.value;
  return { ok: true, contact };
}

/** The share form: nothing typed means no contact. Anything typed is checked like a payload. */
export function contactFromForm(fields: { fn: string; email: string; tel: string }): ContactCheck {
  if (!fields.fn.trim() && !fields.email.trim() && !fields.tel.trim()) {
    return { ok: true, contact: null };
  }
  return validateContact(fields);
}
