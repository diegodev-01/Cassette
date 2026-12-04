import type { RefObject } from "react";

interface AppHeaderProps {
  /** The tape on screen: its J-Card title, or "Untitled tape". */
  tapeTitle: string;
  /** The tape differs from the last saved or loaded one. */
  dirty: boolean;
  /**
   * Mobile keeps the wordmark and the New and Save actions only. Library and Share live in the
   * bottom bar.
   */
  mobile: boolean;
  /** A tape needs at least one Side A track to be saved. */
  canSave: boolean;
  saving: boolean;
  storageUnavailable: boolean;
  onNew: () => void;
  onSave: () => void;
  onOpenLibrary: () => void;
  onOpenShare: () => void;
  libraryButtonRef: RefObject<HTMLButtonElement | null>;
  shareButtonRef: RefObject<HTMLButtonElement | null>;
}

export const SAVE_HINT = "Add a track to Side A to save the tape.";

/**
 * The top bar: the wordmark, the tape title with an unsaved marker, and the tape actions. New
 * tape and Save always show their full accessible names ("New tape", "Save tape"), and the
 * visible text is shortened.
 */
export function AppHeader({
  tapeTitle,
  dirty,
  mobile,
  canSave,
  saving,
  storageUnavailable,
  onNew,
  onSave,
  onOpenLibrary,
  onOpenShare,
  libraryButtonRef,
  shareButtonRef,
}: AppHeaderProps) {
  return (
    <header className="flex shrink-0 items-center gap-3 border-b border-line bg-surface px-3 py-2 md:px-4 lg:px-6">
      <h1 className="font-display text-2xl leading-none tracking-tight text-accent">Cassette</h1>

      {!mobile && (
        <p className="flex min-w-0 flex-1 items-center gap-2 font-mono text-sm text-ink-muted">
          <span className="sr-only">Current tape: </span>
          <span data-testid="tape-title" className="truncate text-ink">
            {tapeTitle}
          </span>
          {dirty && (
            <span className="shrink-0 text-accent-strong">
              <span aria-hidden="true">●</span>
              <span className="sr-only"> Unsaved changes</span>
            </span>
          )}
        </p>
      )}

      <div className="ml-auto flex items-center gap-2">
        <button type="button" onClick={onNew} className="ui-button">
          New<span className="sr-only"> tape</span>
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={!canSave || saving || storageUnavailable}
          aria-describedby={canSave ? undefined : "save-hint"}
          className="ui-button ui-button-primary"
        >
          Save<span className="sr-only"> tape</span>
        </button>
        {!canSave && (
          <span id="save-hint" className="sr-only">
            {SAVE_HINT}
          </span>
        )}
        {!mobile && (
          <>
            <button
              ref={libraryButtonRef}
              type="button"
              aria-haspopup="dialog"
              onClick={onOpenLibrary}
              className="ui-button"
            >
              Library
            </button>
            <button
              ref={shareButtonRef}
              type="button"
              aria-haspopup="dialog"
              onClick={onOpenShare}
              className="ui-button"
            >
              Share
            </button>
          </>
        )}
      </div>
    </header>
  );
}
