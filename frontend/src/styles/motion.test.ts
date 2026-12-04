/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DIALOG_TRANSITION_MS } from "../components/ui/Dialog";
import { FLIP_DURATION_MS } from "../components/cassette/flip";

// The motion rules live in CSS, which jsdom does not evaluate. These tests read the source and check
// the contract: what animates, how long, and what reduced motion turns off.
const read = (file: string) => readFileSync(resolve(process.cwd(), "src", file), "utf8");
const index = read("index.css");
const deck = read("styles/deck.css");

/** The body of the first rule or at-rule whose header contains `header`. */
function block(css: string, header: string): string {
  const start = css.indexOf(header);
  if (start === -1) throw new Error(`No "${header}" in the CSS`);
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") depth -= 1;
    if (depth === 0) return css.slice(open + 1, i);
  }
  throw new Error(`Unclosed block for "${header}"`);
}

const ms = (css: string, name: string): number => {
  const match = new RegExp(`${name}:\\s*(\\d+)ms`).exec(css);
  if (!match) throw new Error(`No ${name} in the CSS`);
  return Number(match[1]);
};

/** Properties named in `transition: ...` declarations of a block. */
const transitioned = (css: string) =>
  Array.from(css.matchAll(/transition:\s*([^;]+);/g)).flatMap((m) =>
    m[1].split(",").map((part) => part.trim().split(/\s+/)[0]),
  );

describe("button motion", () => {
  it("presses a key in 60 to 90 ms, animating transform only", () => {
    const travel = ms(index, "--duration-key");
    expect(travel).toBeGreaterThanOrEqual(60);
    expect(travel).toBeLessThanOrEqual(90);
    for (const css of [block(index, ".ui-button {"), block(index, ".ui-icon-button {"), block(deck, ".deck-key {")]) {
      expect(css).toContain("transition: transform var(--duration-key)");
      expect(transitioned(css)).toEqual(["transform"]);
    }
  });

  it("moves a key down on :active, and keeps a latched key down through aria-pressed", () => {
    expect(index).toMatch(/\.ui-button:active[^{]*\{[^}]*translateY\(var\(--travel-key\)\)/);
    expect(deck).toMatch(/\.deck-key:active[^{]*,\s*\.deck-key\[aria-pressed="true"\]\s*\{[^}]*translateY\(var\(--travel-deck-key\)\)/);
    // The Play/Pause toggle latches through `data-state` instead, in the same rule.
    expect(deck).toMatch(/\.deck-key\[data-state="playing"\],\s*\.deck-key\[data-state="paused"\],\s*\.deck-key:active/);
  });

  it("makes the travel minimal and instant with reduced motion", () => {
    const reduced = block(index, "@media (prefers-reduced-motion: reduce)");
    expect(reduced).toContain("--duration-key: 0ms");
    expect(reduced).toContain("--travel-key: 1px");
    expect(reduced).toContain("--travel-deck-key: 1px");
  });
});

describe("overlay motion", () => {
  it("opens and closes dialogs in 180 to 220 ms with opacity and transform only", () => {
    const duration = ms(index, "--duration-overlay");
    expect(duration).toBeGreaterThanOrEqual(180);
    expect(duration).toBeLessThanOrEqual(220);
    expect(DIALOG_TRANSITION_MS).toBe(duration);
    expect(transitioned(block(index, ".ui-dialog-motion {"))).toEqual(["opacity", "transform"]);
  });

  it("slides the tab indicator with a transform", () => {
    expect(transitioned(block(index, ".ui-tab-indicator-motion {"))).toEqual(["transform"]);
  });

  it("slides and fades a toast in", () => {
    expect(block(index, ".ui-toast-motion {")).toContain("animation: ui-toast-in");
    const keyframes = block(index, "@keyframes ui-toast-in");
    const properties = Array.from(keyframes.matchAll(/([a-z-]+):/g)).map((m) => m[1]);
    expect(new Set(properties)).toEqual(new Set(["opacity", "transform"]));
  });

  it("removes the transitions and the toast animation with reduced motion", () => {
    const reduced = block(index, "@media (prefers-reduced-motion: reduce)");
    expect(reduced).toMatch(/\.ui-dialog-motion[^{]*\{\s*transition:\s*none/);
    expect(reduced).toMatch(/\.ui-tab-indicator-motion/);
    expect(reduced).toMatch(/\.ui-toast-motion\s*\{\s*animation:\s*none/);
  });
});

describe("cassette flip motion", () => {
  it("lasts as long as the state machine says", () => {
    expect(ms(deck, "--duration-flip")).toBe(FLIP_DURATION_MS);
  });

  it("rotates in 3D with preserve-3d and a hidden back face", () => {
    expect(block(deck, ".cassette-card {")).toContain("transform-style: preserve-3d");
    expect(block(deck, ".cassette-face {")).toContain("backface-visibility: hidden");
    expect(block(deck, ".cassette-face-back {")).toContain("rotateY(180deg)");
  });

  it("animates transform only", () => {
    const keyframes = block(deck, "@keyframes cassette-flip");
    expect(keyframes).toContain("rotateY(0deg)");
    expect(keyframes).toContain("rotateY(180deg)");
    const properties = Array.from(keyframes.matchAll(/([a-z-]+):/g)).map((m) => m[1]);
    expect(new Set(properties)).toEqual(new Set(["transform"]));
  });

  it("sets will-change only while the turn runs", () => {
    expect(deck.match(/will-change\s*:/g)!.length).toBe(2);
    expect(block(deck, '.cassette-card[data-flip="running"] {')).toContain("will-change: transform");
    // Everywhere else the property is absent, apart from the reduced-motion reset.
    const withoutRunning = deck.replace(block(deck, '.cassette-card[data-flip="running"] {'), "");
    expect(withoutRunning.match(/will-change:\s*[a-z]+/g)).toEqual(["will-change: auto"]);
  });

  it("has no filter on the cassette", () => {
    expect(deck).not.toMatch(/\bfilter\s*:/);
  });

  it("drops the animation with reduced motion", () => {
    const reduced = block(deck, "@media (prefers-reduced-motion: reduce)");
    expect(reduced).toContain("animation: none");
  });
});
