import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SHELL_STYLES } from "../../domain/design";
import { HUB_RADIUS } from "../../player/reels";
import { makeDesign } from "../../test/fixtures";
import { SHELL_THEMES } from "../../themes/shell";
import { CassetteSvg, labelFontSize } from "./CassetteSvg";
import { REEL_RADIUS } from "./geometry";

const draw = (overrides: Parameters<typeof makeDesign>[0] = {}, props: { compact?: boolean; side?: "A" | "B" } = {}) =>
  render(<CassetteSvg design={makeDesign(overrides)} {...props} />).container;

describe("CassetteSvg", () => {
  it("draws the parts of a cassette: shell, label, tape window, two reels, screws", () => {
    const svg = draw();
    for (const part of ["shell", "label", "window", "internals", "screws"]) {
      expect(svg.querySelector(`[data-part='${part}']`), part).not.toBeNull();
    }
    expect(svg.querySelectorAll("[data-part='reel']")).toHaveLength(2);
    expect(svg.querySelectorAll("[data-part='screws'] > g")).toHaveLength(4);
  });

  it("gives each reel a hub with six spokes and a spindle hole", () => {
    const svg = draw();
    const hubs = svg.querySelectorAll("[data-reel='hub']");
    expect(hubs).toHaveLength(2);
    for (const hub of hubs) {
      expect(hub.querySelectorAll("line")).toHaveLength(6);
      expect(Number(hub.querySelector("circle")!.getAttribute("r"))).toBeCloseTo(HUB_RADIUS * REEL_RADIUS, 5);
    }
  });

  it("draws the magnetic tape as a brown pack around each hub, and a tape run between the guides", () => {
    const svg = draw();
    const packs = svg.querySelectorAll<SVGElement>("[data-reel='pack']");
    expect(packs).toHaveLength(2);
    for (const pack of packs) expect(pack.getAttribute("fill")).toMatch(/^url\(#.+-tape\)$/);
    const run = svg.querySelector("[data-part='internals'] path[stroke='#4a3020']")!;
    expect(run.getAttribute("d")).toMatch(/^M\d+ \d+L\d+ \d+H\d+L\d+ \d+$/);
    expect(svg.querySelector("radialGradient")!.innerHTML).toContain("#6a4528");
  });

  it("cuts the tape window and the head opening out of the shell (even-odd)", () => {
    const shell = draw().querySelector("[data-part='shell'] path")!;
    expect(shell.getAttribute("fill-rule")).toBe("evenodd");
    expect(shell.getAttribute("d")!.match(/M/g)).toHaveLength(3);
  });

  it.each(SHELL_STYLES)("gives the %s shell its own finish", (shell) => {
    const svg = draw({ shell });
    const { finish } = SHELL_THEMES[shell];
    const body = svg.querySelector("[data-part='shell'] path")!;
    expect(body.getAttribute("fill-opacity")).toBe(String(finish.opacity));
    expect(body.getAttribute("stroke")).toBe(finish.edge);
    const stops = Array.from(svg.querySelectorAll("linearGradient stop")).slice(0, 3);
    expect(stops.map((stop) => stop.getAttribute("stop-color"))).toEqual([...finish.stops]);
    expect(svg.querySelector("[data-part='screws'] circle")!.getAttribute("fill")).toBe(finish.screw);
  });

  it("makes clear and neon plastic translucent and the rest opaque, using opacity and gradients only", () => {
    const opacity = (shell: (typeof SHELL_STYLES)[number]) => SHELL_THEMES[shell].finish.opacity;
    expect(opacity("clear_90s")).toBeLessThan(0.6);
    expect(opacity("neon")).toBeLessThan(0.9);
    expect(opacity("matte_black")).toBe(1);
    expect(opacity("bone_white")).toBe(1);
    expect(opacity("gold")).toBe(1);
    for (const shell of SHELL_STYLES) {
      const svg = draw({ shell });
      expect(svg.querySelector("filter, feTurbulence, feGaussianBlur"), shell).toBeNull();
    }
  });

  it("looks different for every shell", () => {
    const looks = SHELL_STYLES.map((shell) => JSON.stringify(SHELL_THEMES[shell].finish));
    expect(new Set(looks).size).toBe(SHELL_STYLES.length);
  });

  it("gives gold a fine grain for the metal look, and the others none", () => {
    expect(draw({ shell: "gold" }).querySelector("pattern")).not.toBeNull();
    expect(SHELL_THEMES.gold.finish.grain).toBeGreaterThan(0);
    for (const shell of SHELL_STYLES.filter((id) => id !== "gold")) {
      expect(SHELL_THEMES[shell].finish.grain).toBe(0);
    }
  });

  it("writes the sticker text in its typography and ink, as a text node", () => {
    const hostile = `<b>x</b>" onload="alert(1)`;
    const svg = draw({ center_sticker: { text: hostile, typography: "pencil", ink: "green" } });
    const label = svg.querySelector("text[data-label='sticker']")!;
    expect(label.textContent).toBe(hostile);
    expect(label.getAttribute("style")).toContain("Caveat");
    expect(svg.querySelector("b")).toBeNull();
    expect(svg.querySelector("[onload]")).toBeNull();
  });

  it("marks the side on the label only when it is told which side", () => {
    expect(draw().querySelector("[data-part='side-marker']")).toBeNull();
    expect(draw({}, { side: "B" }).querySelector("[data-part='side-marker']")!.textContent).toBe("B");
  });

  it("has a compact variant of the same drawing with less detail", () => {
    const full = draw();
    const compact = draw({}, { compact: true });
    expect(compact.querySelector("svg")).toHaveAttribute("data-compact", "true");
    expect(full.querySelector("svg")).not.toHaveAttribute("data-compact");
    expect(compact.querySelectorAll("[data-part='screws'] > g").length).toBeLessThan(
      full.querySelectorAll("[data-part='screws'] > g").length,
    );
    // The same reels, window and label.
    expect(compact.querySelectorAll("[data-part='reel']")).toHaveLength(2);
    expect(compact.querySelector("[data-part='label-paper']")).not.toBeNull();
    expect(compact.querySelector("svg")!.getAttribute("viewBox")).toBe(full.querySelector("svg")!.getAttribute("viewBox"));
  });

  it("uses ids that are unique per drawing, so two cassettes on a page never share a gradient", () => {
    const first = draw();
    const second = draw();
    const ids = (root: HTMLElement) => Array.from(root.querySelectorAll("[id]")).map((el) => el.id);
    for (const id of ids(first)) expect(ids(second)).not.toContain(id);
  });
});

describe("labelFontSize", () => {
  it("is largest for a short text and shrinks as the text grows", () => {
    expect(labelFontSize("Hi")).toBe(24);
    expect(labelFontSize("A very long mixtape")).toBeLessThan(labelFontSize("Mix"));
    expect(labelFontSize("x".repeat(20))).toBeLessThan(labelFontSize("x".repeat(10)));
  });

  it("never goes below the minimum, and handles an empty text", () => {
    expect(labelFontSize("x".repeat(500))).toBe(9);
    expect(labelFontSize("")).toBe(24);
  });

  it("counts code points, not UTF-16 units", () => {
    expect(labelFontSize("😀".repeat(10))).toBe(labelFontSize("x".repeat(10)));
  });

  it("fits the longest sticker (20 code points) in the label width", () => {
    const size = labelFontSize("W".repeat(20));
    expect(size * 0.7 * 20).toBeLessThanOrEqual(232 + 0.5);
  });
});
