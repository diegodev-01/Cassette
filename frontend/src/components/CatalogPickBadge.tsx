import type { SideBEntry } from "../types/sideB";

/**
 * A subtle pill for a Side B track that came from the mood catalog (`origin` is `catalog`), which
 * fills in what live search could not. Live picks are the default and have no pill. The visible
 * text is "Catalog pick" with a dashed border, so it does not rely on colour. Screen readers hear
 * a fuller name that starts with the visible text.
 */
export function CatalogPickBadge({ origin }: Pick<SideBEntry, "origin">) {
  if (origin !== "catalog") return null;
  return (
    <span className="ml-1 rounded border border-dashed border-stone-500 px-1 py-0.5 text-stone-400">
      <span aria-hidden="true">Catalog pick</span>
      <span className="sr-only">Catalog pick, from our mood catalog</span>
    </span>
  );
}
