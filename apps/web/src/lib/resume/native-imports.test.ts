// A module that imports a native library at the top fails to load where the
// library is missing (Cloudflare Workers), and takes every page and server
// action that reaches it down with it. That happened with sharp.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const web = path.resolve(__dirname, "../../..");
const repository = path.join(web, "../..");

/** Replaced by a Workers implementation in next.config.ts, so never bundled there. */
const replacedOnWorkers = ["apps/web/src/lib/image-processor-node.ts"];

const nativeModules = "sharp|canvas|@napi-rs/[\\w-]+|@resvg/resvg-js|bcrypt|argon2|better-sqlite3";
// Value imports and requires written at the start of a line; `import type` and
// `await import()` load nothing when the module is evaluated.
const topLevel = new RegExp(
  `^(?:(?:import|export)(?!\\s+type\\b)[^;]*?\\bfrom\\s+|import\\s+|(?:const|let|var)\\s[^\\n]*?=\\s*require\\()["'](?:${nativeModules})["']`,
  "m",
);

function sources(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.(test|d)\.tsx?$/.test(file) && !file.includes("node_modules"))
    .map((file) => path.join(directory, file));
}

describe("native modules", () => {
  it("are recognised when imported at the top level", () => {
    expect(topLevel.test('import sharp from "sharp";')).toBe(true);
    expect(topLevel.test('import {\n  Canvas,\n} from "@napi-rs/canvas";')).toBe(true);
    expect(topLevel.test('const sharp = require("sharp");')).toBe(true);
    expect(topLevel.test('import type { Sharp } from "sharp";')).toBe(false);
    expect(topLevel.test('  const sharp = (await import("sharp")).default;')).toBe(false);
  });

  it("are not imported at the top level by anything the Worker bundles", () => {
    const packages = readdirSync(path.join(repository, "packages"))
      .map((name) => path.join(repository, "packages", name, "src"));
    const files = [path.join(web, "src"), ...packages].flatMap((directory) => {
      try {
        return sources(directory);
      } catch {
        return [];
      }
    });
    expect(files.length).toBeGreaterThan(500);
    const offenders = files
      .filter((file) => topLevel.test(readFileSync(file, "utf8")))
      .map((file) => path.relative(repository, file).replaceAll(path.sep, "/"));
    expect(offenders).toEqual(replacedOnWorkers);
  });

  it("keeps replacing the one module that may", () => {
    expect(readFileSync(path.join(web, "next.config.ts"), "utf8")).toContain("image-processor-node");
  });
});
