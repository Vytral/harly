import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import * as node from "./catalogs";
import * as workers from "./catalogs-workers";

const source = path.join(process.cwd(), "src");
const sources = readdirSync(source, { recursive: true, encoding: "utf8" }).filter(
  (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file),
);

describe("the Workers catalogs", () => {
  it("export what the bundled ones do", () => {
    expect(Object.keys(workers).sort()).toEqual(Object.keys(node).sort());
  });

  // An import the Workers build does not swap bundles all six languages again,
  // some 4 MB for each server layer that reaches it.
  it("replace every import of the bundled ones", () => {
    const config = readFileSync(path.join(process.cwd(), "next.config.ts"), "utf8");
    const literal = config.match(/NormalModuleReplacementPlugin\(\s*(?:\/\/.*\n\s*)*\/(.*catalogs\$)\//)?.[1];
    expect(literal).toBeDefined();
    const replaced = new RegExp(literal!);
    const imports = sources.flatMap((file) =>
      [...readFileSync(path.join(source, file), "utf8").matchAll(/["']([^"']*\/catalogs)["']/g)].map((match) => match[1]!),
    );
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((request) => !replaced.test(request))).toEqual([]);
  });
});

// English too: each copy is some 600 KB of a 64 MiB Worker.
describe("catalog files", () => {
  it("are only imported by the module the Workers build swaps", () => {
    const importers = sources.filter((file) => /from "[./]*messages\/[\w-]+\.json"/.test(readFileSync(path.join(source, file), "utf8")));
    // `import type` is erased; the other two only run in tests.
    expect(
      importers.filter((file) => /^import (?!type ).*messages\//m.test(readFileSync(path.join(source, file), "utf8"))).sort(),
    ).toEqual(["components/ui/render-for-test.tsx", "i18n/catalogs.ts", "test-support/intl-server-mock.ts", "test-support/translator.ts"]);
  });
});
