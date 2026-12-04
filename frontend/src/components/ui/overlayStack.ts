/**
 * Bookkeeping shared by every open dialog: which one is on top, which parts of the page are
 * inert behind it, and the body scroll lock. Only the top dialog reacts to the keyboard, and
 * only its layer is interactive, so a confirm dialog opened inside a modal works as expected.
 */

/** Never made inert: they are not part of the page the user sees or reads. */
const IGNORED_TAGS = new Set(["SCRIPT", "STYLE", "LINK", "TEMPLATE", "NOSCRIPT"]);

/** An element that must stay live while a dialog is open, such as the toast region. */
export const INERT_EXEMPT_ATTRIBUTE = "data-inert-exempt";

const stack: HTMLElement[] = [];
/** Elements this module set `inert` on. Anything that was already inert is left alone. */
const touched = new Set<Element>();
let previousOverflow = "";

function sync(): void {
  const top = stack[stack.length - 1];

  for (const element of touched) {
    if (!element.isConnected) touched.delete(element);
  }

  for (const child of Array.from(document.body.children)) {
    if (!(child instanceof HTMLElement) || IGNORED_TAGS.has(child.tagName)) continue;
    const live = top === undefined || child === top || child.hasAttribute(INERT_EXEMPT_ATTRIBUTE);
    if (live) {
      if (touched.delete(child)) child.removeAttribute("inert");
    } else if (!child.hasAttribute("inert")) {
      child.setAttribute("inert", "");
      touched.add(child);
    }
  }
}

/**
 * Puts `layer` on top of the stack: everything else in `document.body` becomes inert and the
 * body stops scrolling. Returns the function that undoes it, restoring what was there before.
 */
export function registerOverlay(layer: HTMLElement): () => void {
  if (stack.length === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  stack.push(layer);
  sync();

  return () => {
    const index = stack.lastIndexOf(layer);
    if (index !== -1) stack.splice(index, 1);
    sync();
    if (stack.length === 0) document.body.style.overflow = previousOverflow;
  };
}

export function isTopOverlay(layer: HTMLElement | null): boolean {
  return layer !== null && stack[stack.length - 1] === layer;
}

/** Elements a keyboard user can reach with Tab inside `root`, in DOM order. */
const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export function focusableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) =>
      element.getAttribute("tabindex") !== "-1" &&
      element.closest("[hidden], [inert], [aria-hidden='true']") === null,
  );
}
