/** How long "Copied!" stays next to the button. */
export const COPIED_RESET_MS = 2000;
export const COPIED_MESSAGE = "Copied!";
export const COPY_FAILED_MESSAGE = "Couldn't copy automatically. Select the link and copy it.";

/**
 * Copies with the Clipboard API, and falls back to selecting the text and `execCommand`: in
 * `input` when there is one, else in a throwaway text area.
 */
export async function copyText(text: string, input?: HTMLInputElement | null): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Blocked or unavailable: try the fallback.
  }
  if (typeof document.execCommand !== "function") return false;
  const area = input ? null : document.createElement("textarea");
  try {
    if (area) {
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
    } else if (input) {
      input.focus();
      input.select();
    }
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area?.remove();
  }
}
