import { useId } from "react";
import { DESIGN_LIMITS, codePointLength } from "../domain/design";

interface DedicationFieldProps {
  dedication: string;
  onChange: (dedication: string) => void;
}

/** Number of lines of the dedication. An empty dedication has none. */
function lineCount(text: string): number {
  return text === "" ? 0 : text.split("\n").length;
}

/**
 * Back-case dedication: a labelled textarea with its counters, and a preview of the back of
 * the case. The preview shows line breaks with `white-space: pre-line` on a text node, never as HTML.
 */
export function DedicationField({ dedication, onChange }: DedicationFieldProps) {
  const id = useId();
  const inputId = `${id}-dedication`;
  const counterId = `${id}-counter`;
  const count = codePointLength(dedication);
  const lines = lineCount(dedication);
  const { dedication: maxChars, dedicationLines: maxLines } = DESIGN_LIMITS;

  let limitMessage = "";
  if (count >= maxChars) limitMessage = `Limit of ${maxChars} characters reached`;
  else if (lines >= maxLines) limitMessage = `Limit of ${maxLines} lines reached`;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <label htmlFor={inputId} className="font-mono text-sm text-stone-100">
          Dedication
        </label>
        <textarea
          id={inputId}
          rows={maxLines}
          value={dedication}
          aria-describedby={counterId}
          onChange={(event) => onChange(event.target.value)}
          className="rounded border border-stone-600 bg-stone-800 px-3 py-2 text-stone-100"
        />
        <p id={counterId} className="font-mono text-xs text-stone-400">
          {count} / {maxChars} characters, {lines} / {maxLines} lines
        </p>
        {/* Announced politely, and only while a limit is reached, so typing is not interrupted. */}
        <p role="status" aria-live="polite" className="sr-only">
          {limitMessage}
        </p>
      </div>

      <figure className="flex flex-col gap-1">
        <figcaption className="font-mono text-xs text-stone-400">Back case preview</figcaption>
        <div className="mx-auto flex min-h-24 w-full max-w-sm items-center justify-center rounded border border-stone-400 bg-stone-200 px-4 py-6 text-center text-stone-900 shadow">
          {dedication === "" ? (
            <span className="font-mono text-sm text-stone-600 italic">No dedication</span>
          ) : (
            <p
              data-testid="dedication-text"
              className="max-w-full font-serif text-lg break-words whitespace-pre-line"
              style={{ unicodeBidi: "isolate" }}
            >
              {dedication}
            </p>
          )}
        </div>
      </figure>
    </div>
  );
}
