/** Width a character takes, in em. Wider than most faces, so text never overflows. */
export const CHAR_EM = 0.7;

/**
 * The font size that fits `text` on one line of `width`, between `min` and `max`. Counts code
 * points, not UTF-16 units, so an emoji is one character. Rounded to a tenth.
 */
export function fitFontSize(text: string, width: number, max: number, min: number): number {
  const length = Math.max(1, Array.from(text).length);
  const fit = width / (length * CHAR_EM);
  return Math.round(Math.min(max, Math.max(min, fit)) * 10) / 10;
}
