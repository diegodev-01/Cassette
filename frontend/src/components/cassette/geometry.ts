/**
 * Geometry of the SVG cassette, in the units of its `viewBox` (0 0 320 200, the 8:5 shape of a
 * real cassette). The reels, the tape run and the shell cut-outs all read from here, so they
 * stay in line with each other.
 */
export const VIEW_WIDTH = 320;
export const VIEW_HEIGHT = 200;

/** Full radius of a reel, a pack of tape at its fullest. The pack is drawn at this size and scaled. */
export const REEL_RADIUS = 25;

/** Centres of the supply (left) and take-up (right) reels. */
export const REEL_CENTERS = [
  { x: 108, y: 136 },
  { x: 212, y: 136 },
] as const;

/** The two tape guides at the head opening, and the tape run between them. */
export const GUIDES = [
  { x: 96, y: 179 },
  { x: 224, y: 179 },
] as const;

/** Shell outline, tape window (a pill) and head opening, as SVG path data. */
export const SHELL_PATH =
  "M18 4H302A14 14 0 0 1 316 18V182A14 14 0 0 1 302 196H18A14 14 0 0 1 4 182V18A14 14 0 0 1 18 4Z";
export const WINDOW_PATH = "M86 108H234A28 28 0 0 1 234 164H86A28 28 0 0 1 86 108Z";
export const HEAD_OPENING_PATH = "M72 196L88 168H232L248 196Z";

/** Label (paper) area on the front of the shell. */
export const LABEL = { x: 26, y: 16, width: 268, height: 86, radius: 6 } as const;

/** Where the tape leaves each hub: straight down to the guide, so the line never sticks out of a pack. */
export function tapeRunPath(hubRadius: number): string {
  const [supply, takeUp] = REEL_CENTERS;
  const [left, right] = GUIDES;
  return `M${supply.x - hubRadius} ${supply.y}L${left.x} ${left.y}H${right.x}L${takeUp.x + hubRadius} ${takeUp.y}`;
}
