import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Every sign-in, account, portal and staff page must declare `noindex` in its
 * metadata, on the page itself or on a layout above it, so search engines drop
 * the URLs (the proxy's X-Robots-Tag header is the second layer). Career pages
 * must not inherit it.
 */

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, "..", "..", "app");

const NOINDEX_ROOTS = [
  "(auth)",
  "(dashboard)",
  "(fullscreen)",
  "(onboarding)",
  "(portal)",
  join("(public)", "setup"),
  join("(public)", "enter"),
  "admin",
  "change-password",
  "invite",
  "join",
  "no-workspace",
  "oauth",
  "setup-2fa",
  "sign",
];

const NOINDEX_PATTERN = /NOINDEX_METADATA|robots:\s*\{\s*index:\s*false,\s*follow:\s*false/;

function pages(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...pages(full));
    else if (entry.name === "page.tsx") found.push(full);
  }
  return found;
}

function declaresNoindex(file: string): boolean {
  return existsSync(file) && NOINDEX_PATTERN.test(readFileSync(file, "utf8"));
}

/** The page or any layout between it and the app root declares noindex. */
function isCovered(page: string): boolean {
  if (declaresNoindex(page)) return true;
  let dir = dirname(page);
  while (dir.startsWith(appDir)) {
    if (declaresNoindex(join(dir, "layout.tsx"))) return true;
    if (dir === appDir) break;
    dir = dirname(dir);
  }
  return false;
}

describe("noindex coverage", () => {
  it("marks every sign-in, portal and staff page noindex", () => {
    const uncovered = NOINDEX_ROOTS.flatMap((root) => pages(join(appDir, root)))
      .filter((page) => !isCovered(page))
      .map((page) => relative(appDir, page).split(sep).join("/"));
    expect(uncovered).toEqual([]);
  });

  it("never marks the root layout or the career site layout noindex", () => {
    expect(declaresNoindex(join(appDir, "layout.tsx"))).toBe(false);
    expect(declaresNoindex(join(appDir, "(public)", "layout.tsx"))).toBe(false);
    expect(declaresNoindex(join(appDir, "(public)", "page.tsx"))).toBe(false);
  });
});
