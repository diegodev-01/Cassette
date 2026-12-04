import { useId } from "react";
import {
  INK_COLORS,
  LABEL_TYPOGRAPHIES,
  type InkColor,
  type LabelTypography,
} from "../domain/design";
import { INKS } from "../themes/ink";
import { TYPOGRAPHIES } from "../themes/typography";

interface LabelStyleControlsProps {
  /** Group name, for example "J-Card" or "Spine". The two radio groups are named after it. */
  heading: string;
  typography: LabelTypography;
  ink: InkColor;
  onTypographyChange: (typography: LabelTypography) => void;
  onInkChange: (ink: InkColor) => void;
}

const RADIO_LABEL = "ui-choice flex min-h-11 cursor-pointer items-center gap-2 px-3 py-1 text-sm";

/**
 * Typography and ink of one label, as two groups of native radios. The arrow keys move and select
 * inside a group, and Tab goes to the next group. Each typography is named in its own face.
 */
export function LabelStyleControls({
  heading,
  typography,
  ink,
  onTypographyChange,
  onInkChange,
}: LabelStyleControlsProps) {
  const id = useId();

  return (
    <>
      <fieldset className="flex flex-col gap-2">
        <legend className="font-mono text-sm text-ink-muted">{heading} typography</legend>
        <div className="flex flex-wrap gap-3">
          {LABEL_TYPOGRAPHIES.map((option) => (
            <label key={option} className={RADIO_LABEL}>
              <input
                type="radio"
                name={`${id}-typography`}
                value={option}
                checked={typography === option}
                onChange={() => onTypographyChange(option)}
              />
              <span style={{ fontFamily: TYPOGRAPHIES[option].fontFamily }}>
                {TYPOGRAPHIES[option].label}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="font-mono text-sm text-ink-muted">{heading} ink</legend>
        <div className="flex flex-wrap gap-3">
          {INK_COLORS.map((option) => (
            <label key={option} className={RADIO_LABEL}>
              <input
                type="radio"
                name={`${id}-ink`}
                value={option}
                checked={ink === option}
                onChange={() => onInkChange(option)}
              />
              <span
                aria-hidden="true"
                className="h-3 w-3 rounded-full border border-line-strong"
                style={{ backgroundColor: INKS[option].hex }}
              />
              {INKS[option].label}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}
