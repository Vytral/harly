import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/** A call made around the metered model would ignore the monthly limit. */
const src = fileURLToPath(new URL("../..", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const using = (pattern: RegExp) =>
  sources(src)
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => relative(src, file))
    .sort();

describe("AI calls", () => {
  it("only build language models through the metered model", () => {
    expect(using(/\bgetModel\(/)).toEqual(["lib/ai/metered.ts", "lib/ai/registry.ts"]);
  });

  it("only embed where the call is metered", () => {
    expect(using(/\bembed(Many)?\(\{/)).toEqual(["lib/ai/embeddings.ts"]);
  });
});
