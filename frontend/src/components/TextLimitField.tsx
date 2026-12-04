import { useId } from "react";
import { codePointLength } from "../domain/design";

interface TextLimitFieldProps {
  /** The accessible name of the field, for example "J-Card title". */
  label: string;
  value: string;
  /** Maximum code points. The counter and the limit message use it. */
  max: number;
  onChange: (value: string) => void;
  /** Runs when the field gets focus, for example to show the matching side in a preview. */
  onFocus?: () => void;
}

/**
 * A single-line text field with a visible counter, and a polite announcement that is spoken only
 * while the limit is reached, so typing is not interrupted. The cap itself is applied by the
 * reducer; this component only shows and announces it.
 */
export function TextLimitField({ label, value, max, onChange, onFocus }: TextLimitFieldProps) {
  const id = useId();
  const inputId = `${id}-text`;
  const counterId = `${id}-counter`;
  const count = codePointLength(value);

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={inputId} className="font-mono text-sm text-ink">
        {label}
      </label>
      <input
        id={inputId}
        type="text"
        value={value}
        autoComplete="off"
        aria-describedby={counterId}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        className="ui-field min-h-11 px-3 py-2"
      />
      <p id={counterId} className="font-mono text-xs text-ink-muted">
        {count} / {max} characters
      </p>
      <p role="status" aria-live="polite" className="sr-only">
        {count >= max ? `Limit of ${max} characters reached` : ""}
      </p>
    </div>
  );
}
