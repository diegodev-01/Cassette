import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useReducedMotion } from "../../hooks/useReducedMotion";
import { focusableWithin, isTopOverlay, registerOverlay } from "./overlayStack";

/** How long the close transition runs. Keep in step with `--duration-overlay` in index.css. */
export const DIALOG_TRANSITION_MS = 200;

export type DialogVariant = "modal" | "sheet" | "drawer";

export interface DialogProps {
  open: boolean;
  /** Called for Escape, the close button and (when `dismissible`) a backdrop click. */
  onClose: () => void;
  /** The accessible name, shown in the header. */
  title: ReactNode;
  /** Optional text that `aria-describedby` points to, shown under the title. */
  description?: ReactNode;
  /**
   * `modal` is centred, `sheet` is a bottom sheet, `drawer` is a side panel. They differ only
   * in CSS (see `.ui-dialog-*` in index.css).
   */
  variant?: DialogVariant;
  /** A sheet that fills the screen height. Ignored by the other variants. */
  fullHeight?: boolean;
  /** The width of a `modal`. Ignored by the other variants. */
  size?: "md" | "lg";
  /** A click on the backdrop closes the dialog. Escape always does. */
  dismissible?: boolean;
  /** The element that gets focus on open. Defaults to the first focusable element in the body. */
  initialFocus?: RefObject<HTMLElement | null>;
  /**
   * Where focus goes on close when the opener was not focused at open time. Safari and Firefox
   * on macOS do not focus a button when it is clicked.
   */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** Extra classes for the body, for example to lay it out as a column. */
  bodyClassName?: string;
  children: ReactNode;
}

/**
 * An accessible dialog rendered in a `document.body` portal. While it is open it moves focus
 * in, traps Tab, closes on Escape, makes the rest of the page `inert`, locks body scroll and
 * gives focus back to the opener on close. Several can be open at once: only the top one is
 * interactive, and Escape closes one at a time.
 *
 * Open and close animate `opacity` and `transform` only, and not at all when the user prefers
 * reduced motion.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  variant = "modal",
  fullHeight = false,
  size = "md",
  dismissible = false,
  initialFocus,
  returnFocusRef,
  bodyClassName = "",
  children,
}: DialogProps) {
  const reducedMotion = useReducedMotion();
  const titleId = useId();
  const descriptionId = useId();
  const layerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  /** The element that had focus when the dialog opened. */
  const openerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // `rendered` outlives `open` while the close transition plays.
  const [rendered, setRendered] = useState(open);
  if (open && !rendered) setRendered(true);
  // The first frame is drawn closed so that opening is a transition and not a jump.
  const [entered, setEntered] = useState(false);

  useLayoutEffect(() => {
    if (!open) {
      setEntered(false);
      return;
    }
    // Reading layout applies the closed styles before `entered` flips them.
    layerRef.current?.getBoundingClientRect();
    setEntered(true);
  }, [open, rendered]);

  useEffect(() => {
    if (open || !rendered) return;
    if (reducedMotion) {
      setRendered(false);
      return;
    }
    const timer = window.setTimeout(() => setRendered(false), DIALOG_TRANSITION_MS);
    return () => window.clearTimeout(timer);
  }, [open, rendered, reducedMotion]);

  useLayoutEffect(() => {
    const layer = layerRef.current;
    const panel = panelRef.current;
    if (!open || !rendered || !layer || !panel) return;

    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const unregister = registerOverlay(layer);

    const target =
      initialFocus?.current ??
      (bodyRef.current ? focusableWithin(bodyRef.current)[0] : undefined) ??
      closeRef.current ??
      panel;
    target.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTopOverlay(layer) || event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;

      const items = focusableWithin(panel);
      if (items.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!(active instanceof Node) || !panel.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      unregister();
    };
    // `initialFocus` and `returnFocusRef` are read once, when the dialog opens.
  }, [open, rendered]);

  // Focus goes back in a passive effect. React restores the focus it saw before a commit once
  // the commit ends, and a dialog that is still in the DOM for its close transition would win
  // against a layout effect.
  useEffect(() => {
    if (!open || !rendered) return;
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      const returnTo =
        opener && opener !== document.body && opener.isConnected
          ? opener
          : (returnFocusRef?.current ?? null);
      returnTo?.focus({ preventScroll: true });
    };
  }, [open, rendered, returnFocusRef]);

  if (!rendered) return null;

  const state = open && entered ? "open" : "closed";

  return createPortal(
    <div
      ref={layerRef}
      className="ui-dialog-layer"
      data-state={state}
      data-variant={variant}
      data-full={variant === "sheet" && fullHeight ? "true" : undefined}
      data-size={variant === "modal" ? size : undefined}
    >
      <div
        data-ui="dialog-backdrop"
        className={`ui-dialog-backdrop${reducedMotion ? "" : " ui-dialog-motion"}`}
        onClick={dismissible ? () => onCloseRef.current() : undefined}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        // A closing dialog stays in the DOM for the transition and must not take focus.
        inert={!open}
        className={`ui-dialog-panel${reducedMotion ? "" : " ui-dialog-motion"}`}
      >
        <header className="ui-dialog-header">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="ui-dialog-title">
              {title}
            </h2>
            {description && (
              <p id={descriptionId} className="ui-dialog-description">
                {description}
              </p>
            )}
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={() => onCloseRef.current()}
            aria-label="Close"
            className="ui-icon-button shrink-0"
          >
            <span aria-hidden="true">✕</span>
          </button>
        </header>
        <div ref={bodyRef} className={`ui-dialog-body ${bodyClassName}`}>
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
