import { useId } from "react";
import { LABEL_TEMPLATES, type LabelTemplate } from "../domain/design";
import { LABEL_TEMPLATE_THEMES } from "../themes/template";
import { TemplateMini } from "./cassette/LabelArt";

interface TemplatePickerProps {
  template: LabelTemplate;
  onChange: (template: LabelTemplate) => void;
}

/**
 * The four label templates, each with a small drawing of the real label. Native radios, like the
 * shell swatches: arrow keys move and select, and the group is one Tab stop.
 */
export function TemplatePicker({ template, onChange }: TemplatePickerProps) {
  const base = useId();

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-mono text-sm text-ink-muted">Label template</legend>
      <div className="grid grid-cols-2 gap-3">
        {LABEL_TEMPLATES.map((id) => {
          const theme = LABEL_TEMPLATE_THEMES[id];
          const nameId = `${base}-${id}-name`;
          const descriptionId = `${base}-${id}-description`;
          return (
            <label
              key={id}
              data-template-option={id}
              className="ui-choice ui-swatch flex min-h-11 cursor-pointer flex-col gap-2 p-2"
            >
              <input
                type="radio"
                name="label-template"
                value={id}
                checked={template === id}
                aria-labelledby={nameId}
                aria-describedby={descriptionId}
                onChange={() => onChange(id)}
                className="sr-only"
              />
              <TemplateMini template={id} />
              <span id={nameId} className="font-mono text-sm">
                {theme.label}
              </span>
              <span id={descriptionId} className="font-mono text-xs text-ink-muted">
                {theme.description}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
