import type { ReactNode, RefObject } from "react";
import { LibraryIcon, ShareIcon, SideAIcon, SideBIcon, StudioIcon } from "../icons";

export type PanelId = "sideA" | "sideB" | "studio";

export const PANEL_LABELS: Record<PanelId, string> = {
  sideA: "Side A",
  sideB: "Side B",
  studio: "Studio",
};

interface BottomBarProps {
  /** The panel on screen. Its button gets `aria-current="page"`. */
  activePanel: PanelId;
  onSelectPanel: (panel: PanelId) => void;
  libraryOpen: boolean;
  shareOpen: boolean;
  onOpenLibrary: () => void;
  onOpenShare: () => void;
  libraryButtonRef: RefObject<HTMLButtonElement | null>;
  shareButtonRef: RefObject<HTMLButtonElement | null>;
}

interface ItemProps {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  current?: boolean;
  /** An item that opens a dialog says so, and says whether it is open. */
  opens?: { open: boolean };
  buttonRef?: RefObject<HTMLButtonElement | null>;
}

function Item({ label, icon, onClick, current, opens, buttonRef }: ItemProps) {
  return (
    <li className="flex">
      <button
        ref={buttonRef}
        type="button"
        onClick={onClick}
        aria-current={current ? "page" : undefined}
        aria-haspopup={opens ? "dialog" : undefined}
        aria-expanded={opens ? opens.open : undefined}
        className="ui-bar-item"
      >
        {icon}
        <span>{label}</span>
      </button>
    </li>
  );
}

/**
 * The mobile navigation: Side A, Side B and Studio switch the panel above, Library opens a
 * bottom sheet and Share opens the Share sheet. It sits in the page flow below the panel (the
 * shell is as tall as the screen), and keeps clear of the home indicator.
 */
export function BottomBar({
  activePanel,
  onSelectPanel,
  libraryOpen,
  shareOpen,
  onOpenLibrary,
  onOpenShare,
  libraryButtonRef,
  shareButtonRef,
}: BottomBarProps) {
  return (
    <nav
      aria-label="Cassette"
      className="shrink-0 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]"
    >
      <ul className="grid grid-cols-5">
        <Item
          label={PANEL_LABELS.sideA}
          icon={<SideAIcon />}
          current={activePanel === "sideA"}
          onClick={() => onSelectPanel("sideA")}
        />
        <Item
          label={PANEL_LABELS.sideB}
          icon={<SideBIcon />}
          current={activePanel === "sideB"}
          onClick={() => onSelectPanel("sideB")}
        />
        <Item
          label={PANEL_LABELS.studio}
          icon={<StudioIcon />}
          current={activePanel === "studio"}
          onClick={() => onSelectPanel("studio")}
        />
        <Item
          label="Library"
          icon={<LibraryIcon />}
          opens={{ open: libraryOpen }}
          buttonRef={libraryButtonRef}
          onClick={onOpenLibrary}
        />
        <Item
          label="Share"
          icon={<ShareIcon />}
          opens={{ open: shareOpen }}
          buttonRef={shareButtonRef}
          onClick={onOpenShare}
        />
      </ul>
    </nav>
  );
}
