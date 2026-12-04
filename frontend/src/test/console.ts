import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { vi } from "vitest";

/** Helpers for tests of the console layout: tabs, the Library drawer, the Share modal. */

export type TabName = "Side A" | "Side B" | "Studio";

/**
 * Switches the Workbench to a tab. Without `user` it clicks with `fireEvent`, for tests that run
 * on fake timers. On mobile there is no tab list, so use `selectPanelFromBar`.
 */
export async function selectTab(name: TabName, user?: UserEvent): Promise<void> {
  const tab = screen.getByRole("tab", { name });
  if (user) await user.click(tab);
  else fireEvent.click(tab);
}

export type StudioSection = "Shell" | "Label" | "Text";

/**
 * Opens a section of the Studio (the Studio tab, or the mobile Studio sheet, must be open). The
 * Studio starts on Shell. A section that is not open has its controls out of the page's
 * accessibility tree, so a test opens the one it needs first.
 */
export async function selectStudioSection(name: StudioSection, user?: UserEvent): Promise<void> {
  const tab = screen.getByRole("tab", { name });
  if (user) await user.click(tab);
  else fireEvent.click(tab);
}

/** A dialog that is closing stays in the DOM, marked `inert`, until its transition ends. */
async function settled(name: string): Promise<void> {
  const dialog = screen.queryByRole("dialog", { name });
  if (dialog?.hasAttribute("inert")) {
    await waitFor(() => expect(screen.queryByRole("dialog", { name })).not.toBeInTheDocument());
  }
}

/** Opens the Library drawer (if it is not open) and returns its contents. */
export async function openLibrary(user?: UserEvent) {
  await settled("Saved tapes");
  if (!screen.queryByRole("dialog", { name: "Saved tapes" })) {
    const button = screen.getByRole("button", { name: "Library" });
    if (user) await user.click(button);
    else fireEvent.click(button);
  }
  return within(await screen.findByRole("dialog", { name: "Saved tapes" }));
}

/**
 * Opens the Share modal (if it is not open) and returns its contents. The button is "Share…" in
 * the share bar, and "Share" in the bottom bar on mobile (never both).
 */
export async function openShare(user?: UserEvent) {
  await settled("Share");
  if (!screen.queryByRole("dialog", { name: "Share" })) {
    const button = screen.getByRole("button", { name: /^Share…?$/ });
    if (user) await user.click(button);
    else fireEvent.click(button);
  }
  return within(await screen.findByRole("dialog", { name: "Share" }));
}

/** The one toast region of the app. */
export const toastRegion = () => screen.getByRole("status", { name: "Notifications" });

interface Viewport {
  /** Moves the viewport and fires the media query change events. */
  setWidth: (width: number) => void;
}

/**
 * Gives jsdom a `matchMedia` that evaluates `min-width` and `max-width` queries against a
 * width, and tells listeners when it changes. Other queries (such as reduced motion) do not
 * match. Undo with `vi.unstubAllGlobals()`.
 */
export function mockViewport(initialWidth: number): Viewport {
  let width = initialWidth;
  const listeners = new Set<{ query: string; listener: () => void }>();

  const matches = (query: string): boolean => {
    const min = /\(min-width:\s*([\d.]+)px\)/.exec(query);
    if (min) return width >= Number(min[1]);
    const max = /\(max-width:\s*([\d.]+)px\)/.exec(query);
    if (max) return width <= Number(max[1]);
    return false;
  };

  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      get matches() {
        return matches(query);
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) => {
        listeners.add({ query, listener });
      },
      removeEventListener: (_type: string, listener: () => void) => {
        for (const entry of listeners) if (entry.listener === listener) listeners.delete(entry);
      },
    })),
  );

  return {
    setWidth: (next) => {
      width = next;
      act(() => {
        for (const { listener } of [...listeners]) listener();
      });
    },
  };
}

export const VIEWPORT = { mobile: 390, tablet: 820, desktop: 1280 } as const;
