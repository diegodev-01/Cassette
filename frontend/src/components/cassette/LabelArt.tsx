import { memo } from "react";
import type { LabelTemplate } from "../../domain/design";
import { LABEL_TEMPLATE_THEMES } from "../../themes/template";
import { LABEL } from "./geometry";

/**
 * Where the rows of the label sit, in the units of the cassette `viewBox`. The sticker text is
 * centred on `STICKER_BASELINE`, and the side note sits on `NOTE_BASELINE`, above the ruled line
 * at 84. The decoration of every template stays out of both rows.
 */
export const STICKER_BASELINE = 64;
export const NOTE_BASELINE = 82;

interface LabelDecorProps {
  template: LabelTemplate;
  /** The small cassette of the compact Deck leaves out the fine detail (ruled lines). */
  compact?: boolean;
}

/**
 * The printed decoration of a label template, drawn over the paper and under the text. It is
 * decorative only: no text, and nothing from the user. The caller clips it to the label.
 */
export function LabelDecor({ template, compact = false }: LabelDecorProps) {
  const theme = LABEL_TEMPLATE_THEMES[template];
  const left = LABEL.x;
  const right = LABEL.x + LABEL.width;
  const bottom = LABEL.y + LABEL.height;

  switch (template) {
    case "classic_lined":
      return compact ? null : (
        <path
          data-decor="lines"
          d="M36 84H284M36 92H284"
          stroke={theme.rule}
          strokeOpacity={0.18}
          strokeWidth={1}
        />
      );
    case "minimal":
      return (
        <rect
          data-decor="hairline"
          x={left + 5}
          y={LABEL.y + 5}
          width={LABEL.width - 10}
          height={LABEL.height - 10}
          rx={3}
          fill="none"
          stroke={theme.rule}
          strokeOpacity={0.16}
          strokeWidth={1}
        />
      );
    case "retro_stripe":
      return (
        <g data-decor="stripes">
          {theme.stripes.map((color, index) => (
            <rect
              key={color}
              x={left}
              y={bottom - 13 + index * 5}
              width={LABEL.width}
              height={3.4}
              fill={color}
            />
          ))}
        </g>
      );
    case "typewriter_card":
      return (
        <g data-decor="card">
          {/* The heading rule sits above the sticker row, clear of the side marker. */}
          <path
            d={`M64 28H${right - 12}`}
            stroke={theme.stripes[0]}
            strokeOpacity={0.7}
            strokeWidth={1.4}
          />
          {!compact && (
            <path
              d="M36 86H284"
              stroke={theme.rule}
              strokeOpacity={0.2}
              strokeWidth={1}
              strokeDasharray="2 2"
            />
          )}
        </g>
      );
  }
}

interface TemplateMiniProps {
  template: LabelTemplate;
  /** Sample text in the label, so the mini preview shows how text sits on it. */
  sample?: string;
}

/**
 * A small drawing of just the label of a template: paper, decoration and a sample word. It is
 * drawn with the same `LabelDecor` as the cassette, so it is the real thing at a smaller size.
 * Decorative: the caller labels it.
 */
export const TemplateMini = memo(function TemplateMini({ template, sample = "Aa" }: TemplateMiniProps) {
  const theme = LABEL_TEMPLATE_THEMES[template];
  return (
    <svg
      viewBox={`${LABEL.x} ${LABEL.y} ${LABEL.width} ${LABEL.height}`}
      className="block h-auto w-full"
      aria-hidden="true"
      focusable="false"
      data-template={template}
    >
      <rect
        x={LABEL.x}
        y={LABEL.y}
        width={LABEL.width}
        height={LABEL.height}
        rx={LABEL.radius}
        fill={theme.paper.sticker}
        stroke="#000"
        strokeOpacity={0.25}
      />
      <LabelDecor template={template} />
      <text
        x={LABEL.x + LABEL.width / 2}
        y={STICKER_BASELINE}
        textAnchor="middle"
        fontSize={30}
        fill="#1c1917"
        style={{ fontFamily: "ui-monospace, Menlo, monospace" }}
      >
        {sample}
      </text>
    </svg>
  );
});
