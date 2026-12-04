import type { CSSProperties } from "react";
import type { LabelTemplate, TapeDesign } from "../domain/design";
import { INKS } from "../themes/ink";
import { LABEL_TEMPLATE_THEMES } from "../themes/template";
import { TYPOGRAPHIES } from "../themes/typography";
import { fitFontSize } from "./cassette/fit";

interface JCardPreviewProps {
  design: TapeDesign;
  /** A shorter card for the strip above the Studio controls. */
  compact?: boolean;
}

/** Height, in px, the spine text has to fit in. */
const SPINE_TEXT_LENGTH = 130;
const SPINE_MAX_FONT = 15;
const SPINE_MIN_FONT = 8;

/**
 * The printed decoration of a template on the card, as a background. Stripes sit at the bottom
 * and the typewriter card's rule at the top, so neither is under the title.
 */
function decoration(template: LabelTemplate): CSSProperties {
  const theme = LABEL_TEMPLATE_THEMES[template];
  switch (template) {
    case "classic_lined":
      return {
        backgroundImage: `repeating-linear-gradient(to bottom, transparent 0 1.4rem, ${theme.rule}2e 1.4rem calc(1.4rem + 1px))`,
        backgroundPosition: "0 0.5rem",
      };
    case "retro_stripe": {
      const [a, b, c] = theme.stripes;
      return {
        backgroundImage: `linear-gradient(to top, ${a} 0 5px, transparent 5px 8px, ${b} 8px 13px, transparent 13px 16px, ${c} 16px 21px, transparent 21px)`,
      };
    }
    case "typewriter_card":
      return {
        backgroundImage: `linear-gradient(to bottom, transparent 0 0.9rem, ${theme.stripes[0]}b3 0.9rem calc(0.9rem + 1.5px), transparent calc(0.9rem + 1.5px))`,
      };
    case "minimal":
      return {};
  }
}

/**
 * The J-Card insert as it sits in the case: the title in its typography and ink on the paper of
 * the label template, with the spine down the left edge. User text is rendered as text nodes only.
 */
export function JCardPreview({ design, compact = false }: JCardPreviewProps) {
  const { title, typography, ink } = design.j_card;
  const { spine } = design;
  const theme = LABEL_TEMPLATE_THEMES[design.label_template];

  return (
    <figure className="flex flex-col gap-1" data-template={design.label_template}>
      <figcaption className="font-mono text-xs text-ink-muted">J-Card preview</figcaption>
      <div
        className={`ui-paper mx-auto flex w-full max-w-sm overflow-hidden rounded ${compact ? "min-h-28" : "min-h-40"}`}
        style={{ backgroundColor: theme.paper.jCard }}
      >
        <div
          data-part="spine"
          className="flex w-9 shrink-0 items-center justify-center border-r border-black/20"
          style={{ backgroundColor: theme.paper.spine }}
        >
          {spine.text === "" ? (
            <span
              className="font-mono text-[0.65rem] text-on-paper-muted italic"
              style={{ writingMode: "vertical-rl", transform: "rotate(180deg)" }}
            >
              No spine
            </span>
          ) : (
            <span
              data-testid="spine-text"
              className="whitespace-nowrap"
              style={{
                writingMode: "vertical-rl",
                transform: "rotate(180deg)",
                fontFamily: TYPOGRAPHIES[spine.typography].fontFamily,
                color: INKS[spine.ink].hex,
                fontSize: `${fitFontSize(spine.text, SPINE_TEXT_LENGTH, SPINE_MAX_FONT, SPINE_MIN_FONT)}px`,
                unicodeBidi: "isolate",
              }}
            >
              {spine.text}
            </span>
          )}
        </div>
        <div
          data-part="card-front"
          className="flex min-w-0 flex-1 items-center justify-center px-4 py-6 text-center"
          style={decoration(design.label_template)}
        >
          {title === "" ? (
            <span className="font-mono text-sm text-on-paper-muted italic">Untitled</span>
          ) : (
            <span
              className={`max-w-full break-words ${compact ? "text-xl" : "text-3xl"}`}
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
      </div>
    </figure>
  );
}
