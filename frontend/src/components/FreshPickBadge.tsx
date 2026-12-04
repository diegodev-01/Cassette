import type { SideBEntry } from "../types/sideB";

/**
 * A small pill for a Side B track found through an external catalog lookup (`origin` is
 * `discovery`). It shows nothing for a catalog pick. The visible text is "Fresh pick" with a
 * dashed border, so it does not rely on colour. Screen readers hear a fuller name that starts with
 * the visible text.
 */
export function FreshPickBadge({ origin }: Pick<SideBEntry, "origin">) {
  if (origin !== "discovery") return null;
  return (
    <span className="ml-1 rounded border border-dashed border-amber-400 px-1 py-0.5 text-amber-300">
      <span aria-hidden="true">Fresh pick</span>
      <span className="sr-only">Fresh pick, found outside the mood catalog</span>
    </span>
  );
}
