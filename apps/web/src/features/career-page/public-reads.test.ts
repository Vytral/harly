import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const src = join(__dirname, "../..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

describe("career page draft", () => {
  // Public reads show the published page. A new reader of the draft column has
  // to be a staff-only one, and listed here.
  it("is read only by the builder and its preview", () => {
    const readers = sources(src)
      .filter((path) => /careerPageDraft|career_page_draft/.test(readFileSync(path, "utf8")))
      .map((path) => relative(src, path))
      .sort();
    expect(readers).toEqual(["features/career-page/draft.ts", "features/career-page/preview.ts"]);
  });
});
