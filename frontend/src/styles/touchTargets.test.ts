/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Sizes live in CSS, which jsdom does not evaluate, so this reads the source.
const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");

describe("touch targets", () => {
  const query = "@media (max-width: 767.98px), (pointer: coarse)";
  const start = css.indexOf(query);

  it("has a small-screen and touch rule", () => {
    expect(start).toBeGreaterThan(-1);
  });

  it("makes buttons, small buttons, fields and deck keys at least 44px tall there", () => {
    const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
    for (const selector of [".ui-button", ".ui-button-sm", ".ui-field", ".deck-key"]) {
      expect(body, selector).toContain(selector);
    }
    expect(body).toMatch(/min-height:\s*2\.75rem/);
  });

  it("is not inside a layer, so it wins over the component rules", () => {
    const before = css.slice(0, start);
    const opens = (before.match(/@layer[^{]*\{/g) ?? []).length;
    // Every `@layer ... {` before it is closed by the time the media query starts.
    let depth = 0;
    for (const char of before) {
      if (char === "{") depth += 1;
      if (char === "}") depth -= 1;
    }
    expect(depth, `layers opened before: ${opens}`).toBe(0);
  });
});
