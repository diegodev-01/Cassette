/**
 * Reel geometry. The reels turn at a constant speed (a capstan pulls the tape at a fixed rate),
 * so the angle follows the playhead alone. Only the size of the tape packs changes.
 */

/** Degrees the reels turn for each second of tape. */
export const REEL_DEG_PER_SEC = 90;

/** Radius of the empty hub, as a fraction of the full reel radius. */
export const HUB_RADIUS = 0.4;

/** Angle in degrees, from 0 up to but not including 360, for a position in the track. Rewinding turns it back. */
export function reelAngle(timeSec: number, degPerSec: number = REEL_DEG_PER_SEC): number {
  const angle = (timeSec * degPerSec) % 360;
  // `+ 0` turns -0 into 0.
  return (angle < 0 ? angle + 360 : angle) + 0;
}

export interface ReelRadii {
  /** The reel the tape comes off. Full at the start of the side and shrinking. */
  supply: number;
  /** The reel the tape winds onto. Starts at the hub and grows. */
  takeUp: number;
}

/**
 * Radii of the two tape packs, from `HUB_RADIUS` (empty) to 1 (full), for `elapsed` of `total`
 * seconds on the side. The tape on a reel takes up an area that is proportional to its length,
 * so the radius follows the square root of the share of tape. Out-of-range input is clamped,
 * and an empty side counts as the start.
 */
export function reelRadii(elapsed: number, total: number): ReelRadii {
  const share = total > 0 && Number.isFinite(elapsed) ? Math.min(Math.max(elapsed / total, 0), 1) : 0;
  const radius = (tapeShare: number) =>
    Math.sqrt(HUB_RADIUS ** 2 + tapeShare * (1 - HUB_RADIUS ** 2));
  return { supply: radius(1 - share), takeUp: radius(share) };
}
