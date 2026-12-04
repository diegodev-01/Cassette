import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useReducedMotion } from "../../hooks/useReducedMotion";

export interface TabItem {
  /** Stable key for the tab. Used for `value` and in element ids. */
  id: string;
  /** What the tab button shows. */
  label: ReactNode;
  /** The panel. It stays mounted while the tab is inactive, so its state is kept. */
  panel: ReactNode;
}

interface TabsProps {
  /** Accessible name of the tab list. */
  label: string;
  tabs: readonly TabItem[];
  /** The selected tab, when the parent owns the selection. */
  value?: string;
  /** The first selected tab, when `Tabs` owns the selection. */
  defaultValue?: string;
  onValueChange?: (id: string) => void;
  /**
   * Show the tab buttons. A parent that switches panels with its own control (the mobile bottom
   * bar) hides them. The panels stay labelled by their tab.
   */
  showTabList?: boolean;
  /**
   * Draw a bar under the selected tab that slides to the next one. It assumes the tab buttons
   * share the width equally (`flex: 1 1 0`). The slide is left off with reduced motion.
   */
  indicator?: boolean;
  className?: string;
  listClassName?: string;
  tabClassName?: string;
  panelClassName?: string;
}

/**
 * Tabs that follow the WAI-ARIA tabs pattern with automatic activation: the arrow keys, Home
 * and End move focus and select the tab, and only the selected tab is in the Tab order.
 * Inactive panels are `hidden` and not unmounted.
 */
export function Tabs({
  label,
  tabs,
  value,
  defaultValue,
  onValueChange,
  showTabList = true,
  indicator = false,
  className,
  listClassName,
  tabClassName,
  panelClassName,
}: TabsProps) {
  const base = useId();
  const reducedMotion = useReducedMotion();
  const [inner, setInner] = useState(defaultValue ?? tabs[0]?.id);
  const selected = value ?? inner;
  const buttons = useRef(new Map<string, HTMLButtonElement>());

  const select = (id: string, focus: boolean) => {
    if (value === undefined) setInner(id);
    onValueChange?.(id);
    if (focus) buttons.current.get(id)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number;
    switch (event.key) {
      case "ArrowRight":
        next = (index + 1) % tabs.length;
        break;
      case "ArrowLeft":
        next = (index - 1 + tabs.length) % tabs.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = tabs.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    select(tabs[next].id, true);
  };

  const selectedIndex = Math.max(0, tabs.findIndex((tab) => tab.id === selected));
  const tabId = (id: string) => `${base}-tab-${id}`;
  const panelId = (id: string) => `${base}-panel-${id}`;

  return (
    <div className={className}>
      <div role="tablist" aria-label={label} hidden={!showTabList} className={listClassName}>
        {tabs.map((tab, index) => {
          const active = tab.id === selected;
          return (
            <button
              key={tab.id}
              ref={(element) => {
                if (element) buttons.current.set(tab.id, element);
                else buttons.current.delete(tab.id);
              }}
              type="button"
              role="tab"
              id={tabId(tab.id)}
              aria-selected={active}
              aria-controls={panelId(tab.id)}
              tabIndex={active ? 0 : -1}
              onClick={() => select(tab.id, false)}
              onKeyDown={(event) => onKeyDown(event, index)}
              className={tabClassName}
            >
              {tab.label}
            </button>
          );
        })}
        {indicator && showTabList && tabs.length > 0 && (
          <span
            aria-hidden="true"
            data-testid="tab-indicator"
            className={`ui-tab-indicator${reducedMotion ? "" : " ui-tab-indicator-motion"}`}
            style={{
              width: `${100 / tabs.length}%`,
              transform: `translateX(${selectedIndex * 100}%)`,
            }}
          />
        )}
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={panelId(tab.id)}
          aria-labelledby={tabId(tab.id)}
          hidden={tab.id !== selected}
          className={panelClassName}
        >
          {tab.panel}
        </div>
      ))}
    </div>
  );
}
