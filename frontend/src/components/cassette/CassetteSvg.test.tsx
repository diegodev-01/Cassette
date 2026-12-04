import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LABEL_TEMPLATES, SHELL_STYLES } from "../../domain/design";
import { HUB_RADIUS } from "../../player/reels";
import { makeDesign } from "../../test/fixtures";
import { SHELL_THEMES } from "../../themes/shell";
import { LABEL_TEMPLATE_THEMES } from "../../themes/template";
import { CassetteSvg, labelFontSize, noteFontSize } from "./CassetteSvg";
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

describe("CassetteSvg label template", () => {
  it.each(LABEL_TEMPLATES)("draws the %s template on its own paper", (label_template) => {
    const svg = draw({ label_template });
    const root = svg.querySelector("svg")!;
    expect(root).toHaveAttribute("data-template", label_template);
    expect(svg.querySelector("[data-part='label-paper']")).toHaveAttribute(
      "fill",
      LABEL_TEMPLATE_THEMES[label_template].paper.sticker,
    );
  });

  it("draws the decoration of each template, and only that one", () => {
    const has = (template: (typeof LABEL_TEMPLATES)[number], part: string) =>
      draw({ label_template: template }).querySelector(`[data-decor='${part}']`) !== null;
    expect(has("classic_lined", "lines")).toBe(true);
    expect(has("minimal", "hairline")).toBe(true);
    expect(has("retro_stripe", "stripes")).toBe(true);
    expect(has("typewriter_card", "card")).toBe(true);
    expect(has("classic_lined", "stripes")).toBe(false);
    expect(has("retro_stripe", "lines")).toBe(false);
  });

  it("draws the three stripes in the template's colours", () => {
    const rects = draw({ label_template: "retro_stripe" }).querySelectorAll("[data-decor='stripes'] rect");
    expect(Array.from(rects).map((rect) => rect.getAttribute("fill"))).toEqual([
      ...LABEL_TEMPLATE_THEMES.retro_stripe.stripes,
    ]);
  });

  it("keeps the ruled lines out of the small Deck cassette, and the stripes in", () => {
    expect(draw({ label_template: "classic_lined" }, { compact: true }).querySelector("[data-decor='lines']")).toBeNull();
    expect(
      draw({ label_template: "retro_stripe" }, { compact: true }).querySelectorAll("[data-decor='stripes'] rect"),
    ).toHaveLength(3);
  });

  it("clips the decoration to the label, under the text", () => {
    const svg = draw({ label_template: "retro_stripe" });
    const decor = svg.querySelector("[data-decor='stripes']")!;
    expect(decor.parentElement).toHaveAttribute("clip-path");
    const order = Array.from(svg.querySelectorAll("[data-part='label'] > *")).map(
      (node) => node.querySelector("[data-decor]") !== null || node.getAttribute("data-part"),
    );
    // paper, then decoration, then the text group
    expect(order[0]).toBe("label-paper");
    expect(order[1]).toBe(true);
  });

  it("never draws the spine on the cassette: it belongs to the case", () => {
    const svg = draw({ spine: { text: "Spine words", typography: "printed", ink: "black" } });
    expect(svg.textContent).not.toContain("Spine words");
  });
});

describe("CassetteSvg side notes", () => {
  const notes = { a: "Daytime", b: "After dark" };
  const noteOf = (side?: "A" | "B") =>
    draw({ side_notes: notes }, { side }).querySelector("text[data-label='side-note']");

  it("prints the note of the side shown", () => {
    expect(noteOf("A")).toHaveTextContent("Daytime");
    expect(noteOf("A")).toHaveAttribute("data-side", "A");
    expect(noteOf("B")).toHaveTextContent("After dark");
    expect(noteOf("B")).toHaveAttribute("data-side", "B");
  });

  it("prints no note without a side, or when that side has none", () => {
    expect(noteOf(undefined)).toBeNull();
    expect(draw({ side_notes: { a: "", b: "Only B" } }, { side: "A" }).querySelector("text[data-label='side-note']")).toBeNull();
  });

  it("writes the note in the sticker's typography and ink", () => {
    const note = draw(
      { side_notes: notes, center_sticker: { text: "", typography: "typewriter", ink: "red" } },
      { side: "A" },
    ).querySelector("text[data-label='side-note']")!;
    expect(note.getAttribute("style")).toContain("Special Elite");
  });

  it("renders a hostile note as text, never as markup or style", () => {
    const hostile = '<img src=x onerror=alert(1)>"; fill: red';
    const svg = draw({ side_notes: { a: hostile, b: "" } }, { side: "A" });
    expect(svg.querySelector("img")).toBeNull();
    const note = svg.querySelector("text[data-label='side-note']")!;
    expect(note.textContent).toBe(hostile);
    expect(note.getAttribute("style")).not.toContain("onerror");
  });

  it("sits on the line of the label, clear of the sticker row", () => {
    const note = draw({ side_notes: notes }, { side: "A" }).querySelector("text[data-label='side-note']")!;
    const sticker = draw({ center_sticker: { text: "x", typography: "marker", ink: "black" } }).querySelector(
      "text[data-label='sticker']",
    )!;
    expect(Number(note.getAttribute("y"))).toBeGreaterThan(Number(sticker.getAttribute("y")));
  });
});

describe("noteFontSize", () => {
  it("is smaller than the sticker size, and fits the longest note (24) in the label width", () => {
    expect(noteFontSize("Hi")).toBe(13);
    expect(noteFontSize("Hi")).toBeLessThan(labelFontSize("Hi"));
    expect(noteFontSize("W".repeat(24)) * 0.7 * 24).toBeLessThanOrEqual(232 + 0.5);
    expect(noteFontSize("x".repeat(500))).toBe(8);
  });
});
