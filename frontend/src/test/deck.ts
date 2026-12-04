/** Helpers for tests of the deck display (the telemetry column and the time bar). */

/** The text of one VFD value, such as `track-elapsed`, `track-remaining`, `side-elapsed`, `status`. */
export function vfd(name: string, root: ParentNode = document): string | null {
  return root.querySelector(`[data-vfd="${name}"]`)?.textContent ?? null;
}

/** The side the telemetry column shows (`A` or `B`), or `null` when it is not in the page. */
export function deckSide(root: ParentNode = document): string | null {
  return root.querySelector(".vfd-panel")?.getAttribute("data-side") ?? null;
}
