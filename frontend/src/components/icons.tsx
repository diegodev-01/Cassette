import type { ReactNode } from "react";

/** Transport icons: one filled style, drawn on a 24px grid, decorative (`aria-hidden`). */
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="currentColor"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

export const PlayIcon = () => (
  <Icon>
    <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" />
  </Icon>
);

export const PauseIcon = () => (
  <Icon>
    <rect x="6" y="5" width="4" height="14" rx="1" />
    <rect x="14" y="5" width="4" height="14" rx="1" />
  </Icon>
);

export const RewindIcon = () => (
  <Icon>
    <path d="M11.5 6.6v10.8a.8.8 0 0 1-1.25.66L3.4 13.1a.8.8 0 0 1 0-1.32l6.85-4.86a.8.8 0 0 1 1.25.66Z" />
    <path d="M20.5 6.6v10.8a.8.8 0 0 1-1.25.66L12.4 13.1a.8.8 0 0 1 0-1.32l6.85-4.86a.8.8 0 0 1 1.25.66Z" />
  </Icon>
);

export const ForwardIcon = () => (
  <Icon>
    <path d="M12.5 6.6v10.8a.8.8 0 0 0 1.25.66l6.85-4.96a.8.8 0 0 0 0-1.32l-6.85-4.86a.8.8 0 0 0-1.25.66Z" />
    <path d="M3.5 6.6v10.8a.8.8 0 0 0 1.25.66l6.85-4.96a.8.8 0 0 0 0-1.32L4.75 5.94A.8.8 0 0 0 3.5 6.6Z" />
  </Icon>
);

export const PreviousIcon = () => (
  <Icon>
    <rect x="5" y="5" width="2.5" height="14" rx="1" />
    <path d="M19 6.6v10.8a.8.8 0 0 1-1.25.66l-7.1-4.96a.8.8 0 0 1 0-1.32l7.1-4.86A.8.8 0 0 1 19 6.6Z" />
  </Icon>
);

export const NextIcon = () => (
  <Icon>
    <rect x="16.5" y="5" width="2.5" height="14" rx="1" />
    <path d="M5 6.6v10.8a.8.8 0 0 0 1.25.66l7.1-4.96a.8.8 0 0 0 0-1.32l-7.1-4.86A.8.8 0 0 0 5 6.6Z" />
  </Icon>
);

export const CloseIcon = () => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.5"
    strokeLinecap="round"
    className="shrink-0"
  >
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);

/** Navigation icons for the mobile bottom bar: outlined, 24px grid, decorative. */
function NavIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="22"
      height="22"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

export const SideAIcon = () => (
  <NavIcon>
    <rect x="3" y="6" width="18" height="12" rx="2" />
    <circle cx="9" cy="12" r="2" />
    <circle cx="15" cy="12" r="2" />
  </NavIcon>
);

export const SideBIcon = () => (
  <NavIcon>
    <path d="M4 7h13l-3-3M20 17H7l3 3" />
  </NavIcon>
);

export const StudioIcon = () => (
  <NavIcon>
    <path d="M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.4-2-.7-1.2 0-2.5 1.4-2.5H17a4 4 0 0 0 4-4C21 6.5 17 3 12 3Z" />
    <circle cx="8" cy="11" r="1" />
    <circle cx="12" cy="7.5" r="1" />
    <circle cx="16" cy="11" r="1" />
  </NavIcon>
);

export const LibraryIcon = () => (
  <NavIcon>
    <path d="M5 4v16M10 4v16" />
    <path d="m14.5 5.5 4.4-1.2 3 14.7-4.4 1.2z" />
  </NavIcon>
);

export const ShareIcon = () => (
  <NavIcon>
    <circle cx="6" cy="12" r="2.5" />
    <circle cx="18" cy="6" r="2.5" />
    <circle cx="18" cy="18" r="2.5" />
    <path d="m8.2 10.8 7.6-3.6M8.2 13.2l7.6 3.6" />
  </NavIcon>
);
