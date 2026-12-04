import { useEffect, useState } from "react";

export type LayoutMode = "mobile" | "tablet" | "desktop";

/**
 * The console layout breakpoints, the same as Tailwind's `md` (768px) and `lg` (1024px):
 * mobile is below 768px, tablet from 768px to 1023px, desktop from 1024px.
 */
export const MOBILE_QUERY = "(max-width: 767.98px)";
export const DESKTOP_QUERY = "(min-width: 1024px)";

function read(): LayoutMode {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "desktop";
  if (window.matchMedia(DESKTOP_QUERY).matches) return "desktop";
  return window.matchMedia(MOBILE_QUERY).matches ? "mobile" : "tablet";
}

/**
 * Which layout is on screen. CSS arranges the page, and this hook decides what is rendered in
 * one place or the other (the bottom bar on mobile, the header buttons on larger screens,
 * a sheet or a drawer), so a control is never in the page twice. Without `matchMedia`, which
 * is the case in jsdom, it is "desktop".
 */
export function useLayoutMode(): LayoutMode {
  const [mode, setMode] = useState(read);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const queries = [window.matchMedia(DESKTOP_QUERY), window.matchMedia(MOBILE_QUERY)];
    const update = () => setMode(read());
    update();
    for (const query of queries) query.addEventListener("change", update);
    return () => {
      for (const query of queries) query.removeEventListener("change", update);
    };
  }, []);

  return mode;
}
