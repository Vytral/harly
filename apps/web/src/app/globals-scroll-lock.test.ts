import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "globals.css"), "utf8");

describe("scroll lock under overflow-x: clip", () => {
  // <html> has overflow-x: clip, so a body overflow: hidden is NOT handed to
  // the viewport and <body> would become the scroll container, carrying the
  // sticky header away. The lock must sit on <html> and leave <body> visible.
  it("moves the lock to the viewport", () => {
    expect(css).toMatch(/html:has\(body\[data-scroll-locked\]\)\s*\{[^}]*overflow:\s*hidden/);
    expect(css).toMatch(/html body\[data-scroll-locked\]\s*\{[^}]*overflow:\s*visible\s*!important/);
  });
});
