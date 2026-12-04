/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// jsdom does not run the CSS cascade, so a dialog whose "open" rule loses to its variant rule
// still passes every DOM test while staying invisible in a browser (it stayed parked off-screen
// with `translateY(100%)`). This reads `index.css` and checks the cascade by selector specificity.
const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");

interface Rule {
  selector: string;
  body: string;
  /** Position in the file: for equal specificity, the later rule wins. */
  order: number;
}

/** Rules whose selector targets the dialog panel, from the flat `@layer components` block. */
function panelRules(): Rule[] {
  const rules: Rule[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  let order = 0;
  while ((match = pattern.exec(css))) {
    const selector = match[1].replace(/\/\*[\s\S]*?\*\//g, "").trim();
    order += 1;
    if (/\.ui-dialog-panel(?![-\w])/.test(selector) && !selector.includes(":focus") && !selector.includes("@")) {
      rules.push({ selector, body: match[2], order });
    }
  }
  return rules;
}

/** (ids, classes + attributes + pseudo-classes, elements) of a single compound selector. */
function specificity(selector: string): number {
  const stripped = selector.replace(/\[[^\]]*\]/g, "[]");
  const attrs = (stripped.match(/\[\]/g) ?? []).length;
  const classes = (stripped.match(/\.[\w-]+/g) ?? []).length;
  const pseudos = (stripped.match(/:(?!:)[\w-]+/g) ?? []).length;
  return attrs + classes + pseudos;
}

const sets = (body: string, property: string) => new RegExp(`(^|[;\\s])${property}\\s*:`).test(body);

describe("dialog panel cascade", () => {
  const rules = panelRules();
  const open = rules.filter((rule) => rule.selector.includes('[data-state="open"]'));
  // A variant rule names a value (`[data-variant="sheet"]`). The open rule only has `[data-variant]`.
  const variants = rules.filter((rule) => /\[data-variant="/.test(rule.selector));

  it("finds the closed rule, the open rule and a rule for each variant", () => {
    expect(open.length).toBeGreaterThan(0);
    for (const variant of ["modal", "sheet", "drawer"]) {
      expect(variants.some((rule) => rule.selector.includes(`[data-variant="${variant}"]`)), variant).toBe(true);
    }
  });

  it("parks the closed panel with a transform in every variant", () => {
    for (const variant of ["modal", "sheet", "drawer"]) {
      const parked = variants.filter(
        (rule) => rule.selector.includes(`[data-variant="${variant}"]`) && sets(rule.body, "transform"),
      );
      expect(parked.length, `${variant} sets a closed transform`).toBeGreaterThan(0);
    }
  });

  it("makes the open rule win over every variant rule that sets transform or opacity", () => {
    const openRule = open.find((rule) => sets(rule.body, "transform") && sets(rule.body, "opacity"));
    expect(openRule, "an open rule that sets transform and opacity").toBeDefined();
    for (const variant of variants.filter((rule) => sets(rule.body, "transform") || sets(rule.body, "opacity"))) {
      const wins =
        specificity(openRule!.selector) > specificity(variant.selector) ||
        (specificity(openRule!.selector) === specificity(variant.selector) && openRule!.order > variant.order);
      expect(wins, `"${openRule!.selector}" must beat "${variant.selector}"`).toBe(true);
    }
  });

  it("resets the transform when open", () => {
    const openRule = open.find((rule) => sets(rule.body, "transform"))!;
    expect(openRule.body).toMatch(/transform:\s*none/);
  });
});
