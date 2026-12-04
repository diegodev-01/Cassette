import { useMemo, useState } from "react";
import { contactFromForm } from "./contact";

const EMPTY_FIELDS = { fn: "", email: "", tel: "" };

/**
 * The share contact form: the typed fields and what they mean (`contactFromForm`). It lives
 * above the Share panel, so the size meter near the tape can read the same contact.
 */
export function useContactForm() {
  const [fields, setFields] = useState(EMPTY_FIELDS);
  const contact = useMemo(() => contactFromForm(fields), [fields]);
  return { fields, setFields, contact };
}

export type ContactForm = ReturnType<typeof useContactForm>;
