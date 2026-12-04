import { SHELL_STYLES, type ShellStyle } from "../domain/design";
import { SHELL_THEMES } from "../themes/shell";

interface ShellSelectorProps {
  shell: ShellStyle;
  onChange: (shell: ShellStyle) => void;
}

export function ShellSelector({ shell, onChange }: ShellSelectorProps) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-mono text-sm text-ink-muted">Cassette shell</legend>
      <div className="flex flex-wrap gap-3">
        {SHELL_STYLES.map((id) => (
          <label
            key={id}
            className="ui-choice flex cursor-pointer items-center gap-2 px-3 py-1 font-mono text-sm"
          >
            <input
              type="radio"
              name="cassette-shell"
              value={id}
              checked={shell === id}
              onChange={() => onChange(id)}
            />
            {SHELL_THEMES[id].label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
