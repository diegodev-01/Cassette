import { labelTextLimit, type InkColor, type LabelId, type LabelTypography } from "../domain/design";
import { LabelStyleControls } from "./LabelStyleControls";
import { TextLimitField } from "./TextLimitField";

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

/**
 * Edits one label (the J-Card, the center sticker or the spine): text, typography and ink. The
 * Studio uses the two parts on their own, in different sections.
 */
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
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="font-mono text-sm text-ink-muted">{heading}</legend>
      <TextLimitField label={textLabel} value={text} max={labelTextLimit(label)} onChange={onTextChange} />
      <LabelStyleControls
        heading={heading}
        typography={typography}
        ink={ink}
        onTypographyChange={onTypographyChange}
        onInkChange={onInkChange}
      />
    </fieldset>
  );
}
