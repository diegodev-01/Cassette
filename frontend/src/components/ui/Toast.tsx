import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useReducedMotion } from "../../hooks/useReducedMotion";
import { INERT_EXEMPT_ATTRIBUTE } from "./overlayStack";

/** How long a toast stays on screen. */
export const TOAST_DURATION_MS = 6000;
/** More than this many at once drops the oldest. */
const MAX_TOASTS = 3;

export interface ToastOptions {
  /**
   * A toast with the same key replaces the earlier one, so a status that changes ("Saving…",
   * "Saved") shows one line and not a pile.
   */
  key?: string;
  durationMs?: number;
}

export interface ToastApi {
  /** Shows a short message and announces it politely. */
  notify: (text: string, options?: ToastOptions) => void;
}

interface ToastItem {
  id: number;
  key: string | null;
  text: string;
}

const ToastContext = createContext<ToastApi | null>(null);

/**
 * The toast API, or `null` outside a `ToastProvider`. Components that can run on their own, such
 * as the player, fall back to their own inline notice when it is `null`.
 */
export function useToast(): ToastApi | null {
  return useContext(ToastContext);
}

/**
 * Owns the one toast region of the app: a single polite `role="status"` live region that is in
 * the page from the first render, so the first message is announced too. It is rendered into
 * `document.body` next to the dialogs and exempt from `inert`, so a notice raised from inside
 * a dialog is still read. Toasts carry no controls and let pointer events through.
 *
 * Errors that need the user's attention are not toasts: they keep `role="alert"` where they are.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const reducedMotion = useReducedMotion();
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    timers.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const notify = useCallback(
    (text: string, { key, durationMs = TOAST_DURATION_MS }: ToastOptions = {}) => {
      const id = nextId.current++;
      setToasts((current) => {
        const kept = key === undefined ? current : current.filter((toast) => toast.key !== key);
        // A replaced toast loses its timer too.
        for (const toast of current) {
          if (!kept.includes(toast)) {
            const timer = timers.current.get(toast.id);
            if (timer !== undefined) window.clearTimeout(timer);
            timers.current.delete(toast.id);
          }
        }
        return [...kept, { id, key: key ?? null, text }].slice(-MAX_TOASTS);
      });
      timers.current.set(
        id,
        window.setTimeout(() => dismiss(id), durationMs),
      );
    },
    [dismiss],
  );

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) window.clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const api = useMemo<ToastApi>(() => ({ notify }), [notify]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {createPortal(
        <div
          {...{ [INERT_EXEMPT_ATTRIBUTE]: "" }}
          data-ui="toast-region"
          className="ui-toast-host"
        >
          <div
            role="status"
            aria-live="polite"
            aria-atomic="false"
            aria-label="Notifications"
            className="ui-toast-list"
          >
            {toasts.map((toast) => (
              <p key={toast.id} className={`ui-toast${reducedMotion ? "" : " ui-toast-motion"}`}>
                {toast.text}
              </p>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}
