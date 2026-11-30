import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * `near-ink` resolves to near-black in light mode and to near-white in dark mode, so
 * a solid `bg-near-ink` surface with `text-white` text is invisible in dark mode.
 * Solid actions must use `bg-primary text-primary-foreground` instead.
 *
 * The auth, setup and enter layouts are wrapped in `.light`, which keeps near-ink
 * dark there, so their brand panels are allowed to pair the two.
 */
const LIGHT_SCOPED_FILES = new Set([
  "app/(public)/enter/_components/enter-brand-panel.tsx",
  "app/(public)/setup/SetupBrandPanel.tsx",
]);

const SOLID_INK = /(^|[\s"'`])bg-near-ink(?![\w/-])/;
const WHITE_TEXT = /(^|[\s"'`])text-white(?![\w/-])/;
const WINDOW_LINES = 3;

/**
 * Returns the 1-based line numbers of `bg-near-ink` class usages whose class list
 * (the lines within a few lines of it) also sets `text-white`.
 */
export function findSolidInkWithWhiteText(source: string): number[] {
  const lines = source.split("\n");
  const hits: number[] = [];
  lines.forEach((line, index) => {
    if (!SOLID_INK.test(line)) return;
    const from = Math.max(0, index - WINDOW_LINES);
    const to = Math.min(lines.length, index + WINDOW_LINES + 1);
    const window = lines.slice(from, to).join("\n");
    if (WHITE_TEXT.test(window)) hits.push(index + 1);
  });
  return hits;
}

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return listSourceFiles(path);
    return path.endsWith(".tsx") && !path.endsWith(".test.tsx") ? [path] : [];
  });
}

describe("findSolidInkWithWhiteText", () => {
  it("flags a solid near-ink button with white text, even across lines", () => {
    const source = [
      "const cls = cn(",
      '  "inline-flex rounded-lg bg-near-ink px-5 py-2.5",',
      '  "text-sm font-semibold text-white shadow-sm",',
      ")",
    ].join("\n");
    expect(findSolidInkWithWhiteText(source)).toEqual([2]);
  });

  it("accepts the semantic primary pairing and translucent or hover-only near-ink", () => {
    const source = [
      '<button className="bg-primary text-primary-foreground hover:bg-primary/90" />',
      '<span className="rounded-full bg-near-ink/10 text-near-ink" />',
      '<span className="hover:bg-near-ink-hover text-white" />',
    ].join("\n");
    expect(findSolidInkWithWhiteText(source)).toEqual([]);
  });
});

describe("solid near-ink surfaces in the app", () => {
  it("never pair bg-near-ink with text-white outside the light-scoped brand panels", () => {
    const srcRoot = fileURLToPath(new URL("../../", import.meta.url));
    const offenders: string[] = [];
    for (const file of listSourceFiles(srcRoot)) {
      const rel = relative(srcRoot, file).split("\\").join("/");
      if (LIGHT_SCOPED_FILES.has(rel)) continue;
      const hits = findSolidInkWithWhiteText(readFileSync(file, "utf8"));
      for (const line of hits) offenders.push(`${rel}:${line}`);
    }
    expect(offenders).toEqual([]);
  });
});
