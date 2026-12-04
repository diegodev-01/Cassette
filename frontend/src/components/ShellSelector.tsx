import { memo, useId } from "react";
import { DEFAULT_TAPE_DESIGN, SHELL_STYLES, type ShellStyle } from "../domain/design";
import { SHELL_THEMES } from "../themes/shell";
import { CassetteSvg } from "./cassette/CassetteSvg";

/** One blank-label design per shell. Module level, so the drawings get the same props every render. */
const SWATCH_DESIGNS = Object.fromEntries(
  SHELL_STYLES.map((id) => [id, { ...DEFAULT_TAPE_DESIGN, shell: id }]),
) as Record<ShellStyle, typeof DEFAULT_TAPE_DESIGN>;

/**
 * The cassette in one finish. It never changes, so it is memoized: typing in any other field
 * re-renders the Studio on every keystroke, and five full drawings should not come with it.
 */
const SwatchDrawing = memo(function SwatchDrawing({ shell }: { shell: ShellStyle }) {
  return <CassetteSvg design={SWATCH_DESIGNS[shell]} compact />;
});

interface ShellSelectorProps {
  shell: ShellStyle;
  onChange: (shell: ShellStyle) => void;
}

/**
 * The shell finishes as large swatches. Each one is the real cassette drawing in that finish (a
 * blank label, so no user text is repeated), not a colour box. The inputs are native radios, so
 * the arrow keys move and select, there is one Tab stop for the group, and Space selects.
 * The drawing is decorative: the name and the finish are the label and description of the radio.
 */
export function ShellSelector({ shell, onChange }: ShellSelectorProps) {
  const base = useId();

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-mono text-sm text-ink-muted">Cassette shell</legend>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {SHELL_STYLES.map((id) => {
          const theme = SHELL_THEMES[id];
          const nameId = `${base}-${id}-name`;
          const descriptionId = `${base}-${id}-description`;
          return (
            <label
              key={id}
              data-swatch={id}
              className="ui-choice ui-swatch flex min-h-11 cursor-pointer flex-col gap-2 p-2"
            >
              <input
                type="radio"
                name="cassette-shell"
                value={id}
                checked={shell === id}
                aria-labelledby={nameId}
                aria-describedby={descriptionId}
                onChange={() => onChange(id)}
                className="sr-only"
              />
              <span aria-hidden="true" className="block">
                <SwatchDrawing shell={id} />
              </span>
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
