import type { Dispatch } from "react";
import type { TapeDesign } from "../../domain/design";
import type { DesignAction } from "../../state/designReducer";
import { DedicationField } from "../DedicationField";
import { JCardPreview } from "../JCardPreview";
import { LabelEditor } from "../LabelEditor";
import { ShellSelector } from "../ShellSelector";
import { TapePreview } from "../TapePreview";

interface StudioPanelProps {
  design: TapeDesign;
  designDispatch: Dispatch<DesignAction>;
}

/**
 * The Studio tab. The case editors are the "Case" section that used to sit in the page,
 * unchanged. Pass 3 replaces them with the customization studio.
 */
export function StudioPanel({ design, designDispatch }: StudioPanelProps) {
  return (
    <section aria-labelledby="case-heading" className="flex flex-col gap-5">
      <h2 id="case-heading" className="font-display text-xl text-amber-400">
        Case
      </h2>
      <ShellSelector
        shell={design.shell}
        onChange={(shell) => designDispatch({ type: "setShell", shell })}
      />
      {/* On wide screens the cassette in the Deck already shows these changes. */}
      <div className="lg:hidden">
        <TapePreview design={design} />
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <LabelEditor
          label="center_sticker"
          heading="Center sticker"
          textLabel="Sticker text"
          text={design.center_sticker.text}
          typography={design.center_sticker.typography}
          ink={design.center_sticker.ink}
          onTextChange={(text) =>
            designDispatch({ type: "setLabelText", label: "center_sticker", text })
          }
          onTypographyChange={(typography) =>
            designDispatch({ type: "setLabelTypography", label: "center_sticker", typography })
          }
          onInkChange={(ink) => designDispatch({ type: "setLabelInk", label: "center_sticker", ink })}
        />
        <LabelEditor
          label="j_card"
          heading="J-Card"
          textLabel="J-Card title"
          text={design.j_card.title}
          typography={design.j_card.typography}
          ink={design.j_card.ink}
          onTextChange={(text) => designDispatch({ type: "setLabelText", label: "j_card", text })}
          onTypographyChange={(typography) =>
            designDispatch({ type: "setLabelTypography", label: "j_card", typography })
          }
          onInkChange={(ink) => designDispatch({ type: "setLabelInk", label: "j_card", ink })}
        />
      </div>
      <JCardPreview design={design} />
      <DedicationField
        dedication={design.dedication}
        onChange={(text) => designDispatch({ type: "setDedication", text })}
      />
    </section>
  );
}
