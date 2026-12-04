import { useId } from "react";
import type { TapeDesign } from "../../domain/design";
import type { PlayerEngine } from "../../player/engine";
import type { SideId } from "../../player/types";
import { HUB_RADIUS } from "../../player/reels";
import { INKS } from "../../themes/ink";
import { SHELL_THEMES } from "../../themes/shell";
import { LABEL_TEMPLATE_THEMES } from "../../themes/template";
import { TYPOGRAPHIES } from "../../themes/typography";
import { TapeReels } from "../TapeReels";
import { fitFontSize } from "./fit";
import { LabelDecor, NOTE_BASELINE, STICKER_BASELINE } from "./LabelArt";
import {
  GUIDES,
  HEAD_OPENING_PATH,
  LABEL,
  REEL_RADIUS,
  SHELL_PATH,
  VIEW_HEIGHT,
  VIEW_WIDTH,
  WINDOW_PATH,
  tapeRunPath,
} from "./geometry";

interface CassetteSvgProps {
  design: TapeDesign;
  /** When given, the reels follow this player. */
  engine?: PlayerEngine;
  /** The small variant for the compact Deck: the same drawing without the fine detail. */
  compact?: boolean;
  /**
   * The side marked on the label (A or B), and the side whose note is printed on it. Without it
   * there is no marker and no note.
   */
  side?: SideId;
}

/** Corner screws: position and the angle of the slot, which differs a little on each. */
const SCREWS = [
  { x: 15, y: 15, slot: 35 },
  { x: 305, y: 15, slot: 110 },
  { x: 15, y: 185, slot: 160 },
  { x: 305, y: 185, slot: 70 },
] as const;

const LABEL_TEXT_WIDTH = 232;
const LABEL_MAX_FONT = 24;
const LABEL_MIN_FONT = 9;
const NOTE_MAX_FONT = 13;
const NOTE_MIN_FONT = 8;

/** Font size, in viewBox units, that fits `text` on one line of the label. Code points, not UTF-16 units. */
export function labelFontSize(text: string): number {
  return fitFontSize(text, LABEL_TEXT_WIDTH, LABEL_MAX_FONT, LABEL_MIN_FONT);
}

/** Font size of the side note, smaller than the sticker text. */
export function noteFontSize(text: string): number {
  return fitFontSize(text, LABEL_TEXT_WIDTH, NOTE_MAX_FONT, NOTE_MIN_FONT);
}

/**
 * The cassette, drawn as an SVG: the shell in the finish of the design, screws, the paper label
 * in the design's template with the sticker text in its typography and ink, the note of the side
 * shown, a recessed tape window, two reels with hubs and spokes, brown tape packs and the tape run
 * between the guides. The shell finishes use gradients and opacity only. The sticker text and the
 * note are text nodes, never markup, and are never put in a style or an attribute other than the
 * font and colour of the chosen palette. The spine is not drawn: it is on the case, not the tape.
 */
export function CassetteSvg({ design, engine, compact = false, side }: CassetteSvgProps) {
  const theme = SHELL_THEMES[design.shell];
  const { finish } = theme;
  const sticker = design.center_sticker;
  const typography = TYPOGRAPHIES[sticker.typography];
  const ink = INKS[sticker.ink];
  const template = LABEL_TEMPLATE_THEMES[design.label_template];
  // The note of the face on show. It is written in the sticker's typography and ink.
  const note = side ? design.side_notes[side === "A" ? "a" : "b"] : "";
  // An id that is safe inside `url(#...)`, and unique per drawing.
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const ref = (name: string) => `${uid}-${name}`;
  const url = (name: string) => `url(#${ref(name)})`;
  const hubRadius = HUB_RADIUS * REEL_RADIUS;
  const fontSize = labelFontSize(sticker.text);

  return (
    <svg
      viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
      className="block h-auto w-full"
      data-compact={compact ? "true" : undefined}
      data-template={design.label_template}
      focusable="false"
    >
      <defs>
        <linearGradient id={ref("shell")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={finish.stops[0]} />
          <stop offset="0.55" stopColor={finish.stops[1]} />
          <stop offset="1" stopColor={finish.stops[2]} />
        </linearGradient>
        <linearGradient id={ref("gloss")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.9" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={ref("glass")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.16" />
          <stop offset="0.5" stopColor="#fff" stopOpacity="0.02" />
          <stop offset="1" stopColor="#fff" stopOpacity="0.08" />
        </linearGradient>
        <radialGradient id={ref("tape")} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0.55" stopColor="#6a4528" />
          <stop offset="0.9" stopColor="#4a3020" />
          <stop offset="1" stopColor="#2e1d12" />
        </radialGradient>
        <pattern id={ref("grain")} width="4" height="2" patternUnits="userSpaceOnUse">
          <rect width="4" height="1" fill="#fff" />
        </pattern>
        <clipPath id={ref("label")}>
          <rect x={LABEL.x} y={LABEL.y} width={LABEL.width} height={LABEL.height} rx={LABEL.radius} />
        </clipPath>
        <clipPath id={ref("window")}>
          <path d={WINDOW_PATH} />
        </clipPath>
      </defs>

      {/* Inside of the shell. Clear and neon plastic let it show through. */}
      <g data-part="internals">
        <path d={SHELL_PATH} fill={finish.inside} />
        {!compact && (
          <>
            <rect x={150} y={170} width={20} height={13} rx={2} fill="#8a7a55" opacity={0.85} />
            <circle cx={130} cy={187} r={4} fill="#000" opacity={0.7} />
            <circle cx={190} cy={187} r={4} fill="#000" opacity={0.7} />
            <path
              d="M30 112V148M290 112V148M36 160H62M258 160H284"
              stroke="#fff"
              strokeOpacity={0.12}
              strokeWidth={2}
              strokeLinecap="round"
            />
          </>
        )}
        <path
          d={tapeRunPath(hubRadius)}
          fill="none"
          stroke="#4a3020"
          strokeWidth={3}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {GUIDES.map((guide) => (
          <circle
            key={guide.x}
            cx={guide.x}
            cy={guide.y}
            r={5.5}
            fill="#2c2f33"
            stroke="#8b9097"
            strokeWidth={1.2}
          />
        ))}
      </g>

      <TapeReels accent={finish.hub} spoke={finish.hubSpoke} tape={url("tape")} engine={engine} />

      {/* The shell, with the window and the head opening cut out of it. */}
      <g data-part="shell">
        <path
          d={`${SHELL_PATH}${WINDOW_PATH}${HEAD_OPENING_PATH}`}
          fillRule="evenodd"
          fill={url("shell")}
          fillOpacity={finish.opacity}
          stroke={finish.edge}
          strokeWidth={1.6}
        />
        {finish.grain > 0 && (
          <path
            d={`${SHELL_PATH}${WINDOW_PATH}${HEAD_OPENING_PATH}`}
            fillRule="evenodd"
            fill={url("grain")}
            opacity={finish.grain * 0.4}
          />
        )}
        <rect
          x={8}
          y={6}
          width={304}
          height={70}
          rx={12}
          fill={url("gloss")}
          opacity={finish.gloss * 0.35}
        />
      </g>

      {/* The label: paper with the sticker text. */}
      <g data-part="label">
        <rect
          data-part="label-paper"
          x={LABEL.x}
          y={LABEL.y}
          width={LABEL.width}
          height={LABEL.height}
          rx={LABEL.radius}
          fill={template.paper.sticker}
          stroke="#000"
          strokeOpacity={0.25}
        />
        <g clipPath={url("label")}>
          <LabelDecor template={design.label_template} compact={compact} />
        </g>
        {side && (
          <g data-part="side-marker">
            <circle cx={46} cy={36} r={11} fill="#1c1917" />
            <text
              x={46}
              y={41.2}
              textAnchor="middle"
              fontSize={14}
              fontWeight={700}
              fill="#fbfaf4"
              style={{ fontFamily: "ui-monospace, Menlo, monospace" }}
            >
              {side}
            </text>
          </g>
        )}
        <g clipPath={url("label")}>
          <text
            data-label="sticker"
            x={LABEL.x + LABEL.width / 2}
            y={STICKER_BASELINE}
            textAnchor="middle"
            fontSize={fontSize}
            fill="currentColor"
            style={{ fontFamily: typography.fontFamily, color: ink.hex, unicodeBidi: "isolate" }}
          >
            {sticker.text}
          </text>
          {note !== "" && (
            <text
              data-label="side-note"
              data-side={side}
              x={LABEL.x + LABEL.width / 2}
              y={NOTE_BASELINE}
              textAnchor="middle"
              fontSize={noteFontSize(note)}
              fill="currentColor"
              style={{ fontFamily: typography.fontFamily, color: ink.hex, unicodeBidi: "isolate" }}
            >
              {note}
            </text>
          )}
        </g>
      </g>

      {/* The tape window and the head opening: a bezel, and the glass over the window. */}
      <g data-part="window">
        <path d={WINDOW_PATH} fill="none" stroke="#000" strokeOpacity={0.6} strokeWidth={2.6} />
        <path d={HEAD_OPENING_PATH} fill="none" stroke="#000" strokeOpacity={0.5} strokeWidth={2} />
        <g clipPath={url("window")}>
          <path d="M60 104H150L112 168H60Z" fill={url("glass")} />
        </g>
      </g>

      <g data-part="screws">
        {(compact ? SCREWS.slice(0, 2) : SCREWS).map((screw) => (
          <g key={`${screw.x}-${screw.y}`}>
            <circle cx={screw.x} cy={screw.y} r={4.6} fill={finish.screw} stroke="#000" strokeOpacity={0.45} />
            <line
              x1={screw.x - 3}
              y1={screw.y}
              x2={screw.x + 3}
              y2={screw.y}
              stroke={finish.screwSlot}
              strokeWidth={1.4}
              transform={`rotate(${screw.slot} ${screw.x} ${screw.y})`}
            />
          </g>
        ))}
      </g>
    </svg>
  );
}
