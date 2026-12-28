import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// One side panel and one way to confirm: see `side-panel.tsx` and `confirm-dialog.tsx`.

const SRC = fileURLToPath(new URL("../..", import.meta.url));

/** Sheets that are not a work surface, each with why. */
const RAW_SHEETS: Record<string, string> = {
  "app/sign/[token]/NativeSigningPage.tsx": "The signature pad on a phone, on the public signing page.",
  "components/dashboard/MobileTabBar.tsx": "Navigation, not a form.",
  "features/automations/builder/canvas/EditorWorkspace.tsx": "The editor's own block library and inspector panes.",
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path) ? [path] : [];
  });
}

const files = sources(SRC).map((path) => ({
  file: relative(SRC, path).split("\\").join("/"),
  source: readFileSync(path, "utf8"),
}));
const using = (pattern: RegExp) =>
  files.filter((file) => !file.file.startsWith("components/ui/") && pattern.test(file.source)).map((file) => file.file).sort();

describe("one side panel and one confirmation", () => {
  it("never asks through the browser's own dialog", () => {
    expect(using(/window\.(confirm|alert)\(/)).toEqual([]);
  });

  it("uses SidePanel rather than a raw sheet", () => {
    expect(using(/<SheetContent\b/)).toEqual(Object.keys(RAW_SHEETS).sort());
  });
});
