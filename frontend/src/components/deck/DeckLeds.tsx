interface DeckLedsProps {
  /** A track is running (playing or loading). */
  running: boolean;
  /** The side on the deck. Without it the A and B LEDs are left out (the display shows the side). */
  side?: "A" | "B";
  /** The browser is offline. */
  offline: boolean;
}

interface LedProps {
  label: string;
  lit: boolean;
  tone?: "amber" | "red";
}

/**
 * One LED with its label. A lit LED is a filled disc with a glow. An unlit one is an empty ring.
 * So the state is the shape, not the colour only, and the label says which LED it is.
 */
export function Led({ label, lit, tone = "amber" }: LedProps) {
  return (
    <span className="deck-led" data-lit={lit ? "true" : "false"} data-tone={tone}>
      <span className="deck-led-lamp" />
      <span className="deck-led-label">{label}</span>
    </span>
  );
}

/**
 * The LEDs of the deck: power, play, the side on the deck (A or B, when given) and offline. Decorative, so the
 * whole group is hidden from assistive technology: the display carries the same state in words.
 */
export function DeckLeds({ running, side, offline }: DeckLedsProps) {
  return (
    <div aria-hidden="true" className="deck-leds">
      <Led label="PWR" lit />
      <Led label="PLAY" lit={running} />
      {side && <Led label="A" lit={side === "A"} />}
      {side && <Led label="B" lit={side === "B"} />}
      <Led label="OFFLINE" lit={offline} tone="red" />
    </div>
  );
}
