import { memo, useId, useState, type Dispatch } from "react";
import { DESIGN_LIMITS, labelTextLimit, type SideNoteId, type TapeDesign } from "../../domain/design";
import type { SideId } from "../../player/types";
import type { DesignAction } from "../../state/designReducer";
import { DedicationField } from "../DedicationField";
import { JCardPreview } from "../JCardPreview";
import { LabelStyleControls } from "../LabelStyleControls";
import { ShellSelector } from "../ShellSelector";
import { TapePreview } from "../TapePreview";
import { TemplatePicker } from "../TemplatePicker";
import { TextLimitField } from "../TextLimitField";
import { Tabs } from "../ui/Tabs";

interface StudioPanelProps {
  design: TapeDesign;
  designDispatch: Dispatch<DesignAction>;
  /**
   * Show the live preview (cassette and J-Card) above the controls and keep it in view while the
   * controls scroll. The desktop Deck already shows the cassette, but its side follows the player,
   * so the Studio keeps its own, which can show either side without touching playback.
   */
  preview?: boolean;
}

const SIDE_LABELS: Record<SideId, string> = { A: "A side", B: "B side" };

/**
 * The live preview strip: the cassette and the case, on the side picked here. The side switch
 * changes only this drawing. The player is not given to it, so playback cannot change.
 */
function StudioPreview({
  design,
  side,
  onSideChange,
}: {
  design: TapeDesign;
  side: SideId;
  onSideChange: (side: SideId) => void;
}) {
  const id = useId();
  const hintId = `${id}-hint`;

  return (
    <div
      data-testid="studio-preview"
      className="sticky top-0 z-10 -mx-4 -mt-4 mb-1 flex flex-col gap-2 border-b border-line bg-surface px-4 pt-4 pb-3"
    >
      <div className="flex flex-wrap items-start gap-3">
        <TapePreview design={design} side={side} compact />
        <div className="min-w-[10rem] flex-1">
          <JCardPreview design={design} compact />
        </div>
      </div>
      <fieldset className="flex flex-wrap items-center gap-2" aria-describedby={hintId}>
        <legend className="sr-only">Preview side</legend>
        <span aria-hidden="true" className="font-mono text-xs text-ink-muted">
          Preview side
        </span>
        {(["A", "B"] as const).map((option) => (
          <label
            key={option}
            className="ui-choice flex min-h-11 cursor-pointer items-center gap-2 px-3 py-1 font-mono text-sm"
          >
            <input
              type="radio"
              name={`${id}-preview-side`}
              value={option}
              checked={side === option}
              onChange={() => onSideChange(option)}
            />
            {SIDE_LABELS[option]}
          </label>
        ))}
        <span id={hintId} className="font-mono text-xs text-ink-muted">
          Preview only. Playback does not change.
        </span>
      </fieldset>
    </div>
  );
}

/**
 * The Studio: a live preview, and three sections to customize the tape. Every change goes to the
 * design as it is typed or picked, and the cassette in the Deck and the preview here follow at
 * once, so there is nothing to apply. The sections are tabs (Shell, Label, Text), and the
 * inactive ones stay mounted so what was typed in them is kept. It is memoized: `App` re-renders
 * for the search box, the player and the library, and none of that changes what is drawn here.
 */
export const StudioPanel = memo(function StudioPanel({
  design,
  designDispatch,
  preview = false,
}: StudioPanelProps) {
  // The side the preview shows. Editing a side note brings that side into view.
  const [previewSide, setPreviewSide] = useState<SideId>("A");

  const setNote = (side: SideNoteId, text: string) =>
    designDispatch({ type: "setSideNote", side, text });

  const setLabelText = (label: "j_card" | "center_sticker" | "spine", text: string) =>
    designDispatch({ type: "setLabelText", label, text });

  const styleControls = (
    label: "j_card" | "center_sticker" | "spine",
    heading: string,
    style: { typography: TapeDesign["j_card"]["typography"]; ink: TapeDesign["j_card"]["ink"] },
  ) => (
    <fieldset className="flex flex-col gap-3">
      <legend className="font-mono text-sm text-ink">{heading}</legend>
      <LabelStyleControls
        heading={heading}
        typography={style.typography}
        ink={style.ink}
        onTypographyChange={(typography) =>
          designDispatch({ type: "setLabelTypography", label, typography })
        }
        onInkChange={(ink) => designDispatch({ type: "setLabelInk", label, ink })}
      />
    </fieldset>
  );

  return (
    <section aria-label="Studio" className="flex flex-col gap-4">
      {preview && (
        <StudioPreview design={design} side={previewSide} onSideChange={setPreviewSide} />
      )}

      <Tabs
        label="Studio sections"
        defaultValue="shell"
        className="flex flex-col gap-4"
        listClassName="ui-segment-list grid grid-cols-3 gap-1 p-1"
        tabClassName="ui-segment"
        panelClassName="flex flex-col gap-5"
        tabs={[
          {
            id: "shell",
            label: "Shell",
            panel: (
              <ShellSelector
                shell={design.shell}
                onChange={(shell) => designDispatch({ type: "setShell", shell })}
              />
            ),
          },
          {
            id: "label",
            label: "Label",
            panel: (
              <>
                <TemplatePicker
                  template={design.label_template}
                  onChange={(template) => designDispatch({ type: "setLabelTemplate", template })}
                />
                {styleControls("j_card", "J-Card", design.j_card)}
                {styleControls("center_sticker", "Center sticker", design.center_sticker)}
                {styleControls("spine", "Spine", design.spine)}
              </>
            ),
          },
          {
            id: "text",
            label: "Text",
            panel: (
              <>
                <TextLimitField
                  label="J-Card title"
                  value={design.j_card.title}
                  max={labelTextLimit("j_card")}
                  onChange={(text) => setLabelText("j_card", text)}
                />
                <TextLimitField
                  label="Sticker text"
                  value={design.center_sticker.text}
                  max={labelTextLimit("center_sticker")}
                  onChange={(text) => setLabelText("center_sticker", text)}
                />
                <TextLimitField
                  label="Spine text"
                  value={design.spine.text}
                  max={labelTextLimit("spine")}
                  onChange={(text) => setLabelText("spine", text)}
                />
                <TextLimitField
                  label="Side A note"
                  value={design.side_notes.a}
                  max={DESIGN_LIMITS.sideNote}
                  onChange={(text) => setNote("a", text)}
                  onFocus={() => setPreviewSide("A")}
                />
                <TextLimitField
                  label="Side B note"
                  value={design.side_notes.b}
                  max={DESIGN_LIMITS.sideNote}
                  onChange={(text) => setNote("b", text)}
                  onFocus={() => setPreviewSide("B")}
                />
                <DedicationField
                  dedication={design.dedication}
                  onChange={(text) => designDispatch({ type: "setDedication", text })}
                />
              </>
            ),
          },
        ]}
      />
    </section>
  );
});
