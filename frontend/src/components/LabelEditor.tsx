import { useId } from "react";
import {
  INK_COLORS,
  LABEL_TYPOGRAPHIES,
  codePointLength,
  labelTextLimit,
  type InkColor,
  type LabelId,
  type LabelTypography,
} from "../domain/design";
import { INKS } from "../themes/ink";
import { TYPOGRAPHIES } from "../themes/typography";

interface LabelEditorProps {
  label: LabelId;
  /** Group name, for example "J-Card" or "Center sticker". */
  heading: string;
  /** Name of the text field, for example "J-Card title". */
  textLabel: string;
  text: string;
  typography: LabelTypography;
  ink: InkColor;
  onTextChange: (text: string) => void;
  onTypographyChange: (typography: LabelTypography) => void;
  onInkChange: (ink: InkColor) => void;
}

const RADIO_LABEL =
  "flex cursor-pointer items-center gap-2 rounded border border-stone-600 px-3 py-1 text-sm text-stone-100 has-[:checked]:border-amber-400 has-[:checked]:text-amber-300 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-amber-400";

/** Edits one label (the J-Card or the center sticker): text, typography and ink. */
export function LabelEditor({
  label,
  heading,
  textLabel,
  text,
  typography,
  ink,
  onTextChange,
  onTypographyChange,
  onInkChange,
}: LabelEditorProps) {
  const id = useId();
  const inputId = `${id}-text`;
  const counterId = `${id}-counter`;
  const max = labelTextLimit(label);
  const count = codePointLength(text);

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="font-mono text-sm text-stone-400">{heading}</legend>

      <div className="flex flex-col gap-1">
        <label htmlFor={inputId} className="font-mono text-sm text-stone-100">
          {textLabel}
        </label>
        <input
          id={inputId}
          type="text"
          value={text}
          autoComplete="off"
          aria-describedby={counterId}
          onChange={(event) => onTextChange(event.target.value)}
          className="rounded border border-stone-600 bg-stone-800 px-3 py-2 text-stone-100"
        />
        <p id={counterId} className="font-mono text-xs text-stone-400">
          {count} / {max} characters
        </p>
        {/* Announced politely, and only while the limit is reached, so typing is not interrupted. */}
        <p role="status" aria-live="polite" className="sr-only">
          {count >= max ? `Limit of ${max} characters reached` : ""}
        </p>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="font-mono text-sm text-stone-400">{heading} typography</legend>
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
        <legend className="font-mono text-sm text-stone-400">{heading} ink</legend>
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
                className="h-3 w-3 rounded-full border border-stone-400"
                style={{ backgroundColor: INKS[option].hex }}
              />
              {INKS[option].label}
            </label>
          ))}
        </div>
      </fieldset>
    </fieldset>
  );
}
