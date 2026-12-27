// The Worker build rewrites its bundle to fit Cloudflare's size limit
// (cloudflare/optimize-bundle.mjs). The rewrites must not change what runs.
import { describe, expect, it } from "vitest";

import {
  shareChunks,
  shareManifestEntries,
  shortenPaths,
} from "../../cloudflare/optimize-bundle.mjs";

/** Runs a bundle that only declares things, and returns one of them. */
function run(code: string, result: string, scope: Record<string, unknown> = {}) {
  // Joined by hand, as wrangler would: imports of the shared copies become aliases.
  const body = code
    .replace(/^import\{([^}]*)\}from"\.\/shared[^"]*";\n/gm, (_, list: string) =>
      [...list.matchAll(/(\w+) as (\w+)/g)].map(([, from, to]) => `const ${to}=${from};`).join(""))
    .replace(/^import\{[^}]*\}from"node:[^"]*";\n/gm, "")
    .replace(/^export const /gm, "const ");
  return new Function(...Object.keys(scope), `${body};return ${result}`)(...Object.values(scope));
}

const commonJs =
  "var __commonJS=(c,m)=>()=>(m||(0,c[Object.keys(c)[0]])((m={exports:{}}).exports,m),m.exports);";

describe("shareChunks", () => {
  const chunk = (id: string, local: string) =>
    `var require_1=__commonJS({"${id}/apps/web/.next/server/chunks/1.js"(exports){let ${local}=2;exports.modules={5:()=>${local}}}});`;

  it("moves a chunk both bundles carry, whatever its locals are called", () => {
    const server = commonJs + chunk(".open-next/server-functions/default", "c2");
    const middleware = commonJs + chunk(".open-next/middleware", "c");
    const result = shareChunks(server, middleware);
    expect(result.count).toBe(1);
    for (const bundle of [result.server("./shared.mjs"), result.middleware("./shared.mjs")]) {
      expect(bundle).not.toContain("exports.modules");
      expect(run(result.shared + bundle, "require_1().modules[5]()")).toBe(2);
    }
  });

  it("keeps two chunks that differ", () => {
    const server = commonJs + chunk(".open-next/server-functions/default", "c").replace("=2", "=3");
    expect(shareChunks(server, commonJs + chunk(".open-next/middleware", "c")).count).toBe(0);
  });
});

describe("shareManifestEntries", () => {
  it("rebuilds every manifest with the same entries in the same order", () => {
    const code =
      `${commonJs}var require_m=__commonJS({"node_modules/next/dist/server/load-manifest.external.js"(exports){` +
      `var v1=["a.js"],v2={"/x/b.js":{id:2,chunks:v1},"/x/a.js":{id:1,chunks:[]}},v3={"/x/a.js":{id:1,chunks:[]},"/x/b.js":{id:2,chunks:v1}};` +
      `exports.all=[v2,v3];}});`;
    const result = shareManifestEntries(code);
    expect(result).toMatchObject({ sections: 2, entries: 2 });
    expect(JSON.stringify(run(result.code, "require_m().all"))).toBe(JSON.stringify(run(code, "require_m().all")));
  });

  it("stops the build when the manifests are not where expected", () => {
    expect(() => shareManifestEntries("var a=1;")).toThrow("manifests were not found");
  });
});

describe("shortenPaths", () => {
  const bundle = (folder: string) =>
    `x("${folder}/node_modules/.pnpm/a@1_react@18/node_modules/a/i.js","${folder}/node_modules/.pnpm/a@1_react@19/node_modules/a/i.js",` +
    `"${folder}/apps/web/page.js","?file=${encodeURIComponent(`${folder}/apps/web/sitemap.ts`)}",{repoRoot:"${folder}"})`;

  it("gives the same bytes from any folder and keeps two copies of a package apart", () => {
    const short = shortenPaths(bundle("/app"), "/app");
    expect(shortenPaths(bundle("/home/runner/work/harly/harly"), "/home/runner/work/harly/harly")).toBe(short);
    const [first, second] = [...short.matchAll(/\.p\/([0-9a-f]{8})\//g)].map((match) => match[1]);
    expect(first).not.toBe(second);
    expect(short).not.toContain("/app/apps");
    expect(short).toContain('repoRoot:"/h"');
  });

  it("leaves a route that only looks like the build folder", () => {
    expect(shortenPaths('redirect("/app/settings")', "/app")).toBe('redirect("/app/settings")');
  });
});
