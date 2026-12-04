import type { TapeDesign } from "../domain/design";
import { INKS, PAPERS } from "../themes/ink";
import { TYPOGRAPHIES } from "../themes/typography";

interface JCardPreviewProps {
  design: TapeDesign;
}

/** The J-Card insert: the title in its typography and ink. The title is rendered as a text node. */
export function JCardPreview({ design }: JCardPreviewProps) {
  const { title, typography, ink } = design.j_card;
  return (
    <figure className="flex flex-col gap-1">
      <figcaption className="font-mono text-xs text-stone-400">J-Card preview</figcaption>
      <div
        className="mx-auto flex min-h-24 w-full max-w-sm items-center justify-center rounded border border-stone-400 px-4 py-6 text-center shadow"
        style={{ backgroundColor: PAPERS.jCard }}
      >
        {title === "" ? (
          <span className="font-mono text-sm text-stone-500 italic">Untitled</span>
        ) : (
          <span
            className="max-w-full text-3xl break-words"
            style={{
              fontFamily: TYPOGRAPHIES[typography].fontFamily,
              color: INKS[ink].hex,
              unicodeBidi: "isolate",
            }}
          >
            {title}
          </span>
        )}
      </div>
    </figure>
  );
}
