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
  studioOpen: boolean;
  onOpenLibrary: () => void;
  onOpenShare: () => void;
  onOpenStudio: () => void;
  libraryButtonRef: RefObject<HTMLButtonElement | null>;
  shareButtonRef: RefObject<HTMLButtonElement | null>;
  studioButtonRef: RefObject<HTMLButtonElement | null>;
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
 * The mobile navigation: Side A and Side B switch the panel above. Studio, Library and Share open
 * full-height or bottom sheets: the Studio keeps its own live preview at the top of its sheet. It sits in the page flow below the panel (the
 * shell is as tall as the screen), and keeps clear of the home indicator.
 */
export function BottomBar({
  activePanel,
  onSelectPanel,
  libraryOpen,
  shareOpen,
  studioOpen,
  onOpenLibrary,
  onOpenShare,
  onOpenStudio,
  libraryButtonRef,
  shareButtonRef,
  studioButtonRef,
}: BottomBarProps) {
  return (
    <nav
      aria-label="Cassette"
      className="ui-bottombar shrink-0 pb-[env(safe-area-inset-bottom)]"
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
          opens={{ open: studioOpen }}
          buttonRef={studioButtonRef}
          onClick={onOpenStudio}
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
