// The Worker build rewrites its bundle to fit Cloudflare's size limit
// (cloudflare/optimize-bundle.mjs). A rewrite must not change what runs, and
// must leave alone what it does not recognise.
import { describe, expect, it } from "vitest";

import { optimize, shortenPaths } from "../../cloudflare/optimize-bundle.mjs";
import { describe as sizeText, uploadSize } from "../../cloudflare/size-report.mjs";

const specifiers = { server: "./shared.mjs", middleware: "./shared.mjs" };
const wrapper =
  "var __commonJS=(c,m)=>()=>(m||(0,c[Object.keys(c)[0]])((m={exports:{}}).exports,m),m.exports);\n";

type Shape = { chunkPath?: string; manifestFile?: string; local?: string; side?: string };

/** One bundle shaped as OpenNext and esbuild shape them, built under `folder`. */
function bundle(folder: string, { chunkPath = ".next/server/chunks/1.js", manifestFile = "load-manifest.external.js", local = "c", side = "server-functions/default" }: Shape = {}) {
  const dependency = `${folder}/node_modules/.pnpm/a@1_react@19/node_modules/a/i.js`;
  return (
    wrapper +
    `var require_1=__commonJS({".open-next/${side}/apps/web/${chunkPath}"(exports){let ${local}="${dependency}";exports.modules={5:()=>${local}}}});\n` +
    (side === "middleware" ? "" :
      `var require_m=__commonJS({".open-next/${side}/node_modules/next/dist/server/${manifestFile}"(exports){` +
      `var v1=["a.js"],v2={"${folder}/apps/web/b.js":{id:"b",chunks:v1},"${dependency}":{id:7,chunks:[]}},v3={"${dependency}":{id:7,chunks:[]},"${folder}/apps/web/b.js":{id:"b",chunks:v1}};` +
      `exports.all=[v2,v3];}});\n`)
  );
}

const middlewareOf = (folder: string, shape: Shape = {}) => bundle(folder, { ...shape, local: "c2", side: "middleware" });

/** Runs a bundle and whatever it imports from the shared module, as wrangler joins them. */
function run(code: string, shared: string | undefined, result: string) {
  const body = `${shared ?? ""}\n${code}`
    .replace(/^import\{([^}]*)\}from"\.\/shared[^"]*";\n/gm, (_, list: string) =>
      [...list.matchAll(/(\w+) as (\w+)/g)].map(([, from, to]) => `const ${to}=${from};`).join(""))
    .replace(/^export const /gm, "const ");
  return new Function(`${body};return ${result}`)();
}

const everything = (out: ReturnType<typeof optimize>) => ({
  manifests: JSON.stringify(run(out.server, out.shared, "require_m().all")),
  chunk: run(out.server, out.shared, "require_1().modules[5]()"),
});

describe("optimize", () => {
  const inputs = (folder: string) => ({ server: bundle(folder), middleware: middlewareOf(folder) });
  const build = (folder: string) => optimize(inputs(folder), { repository: folder, specifiers });

  it("runs the same after all three rewrites", () => {
    const out = build("/srv/harly");
    expect(out.warnings).toEqual([]);
    expect(out.done).toHaveLength(3);
    const before = everything({ ...out, ...inputs("/srv/harly"), shared: undefined });
    expect(everything(out)).toEqual({
      manifests: before.manifests.replaceAll("/srv/harly/", "/h/").replace(/\.pnpm\/[^/]+\/node_modules\//g, `.p/${/\.p\/(\w+)\//.exec(out.server)![1]}/`),
      chunk: before.chunk.replace("/srv/harly/", "/h/").replace(/\.pnpm\/[^/]+\/node_modules\//, `.p/${/\.p\/(\w+)\//.exec(out.server)![1]}/`),
    });
    expect(run(out.middleware!, out.shared, "require_1().modules[5]()")).toBe(everything(out).chunk);
  });

  it("is a function of its input, whatever the folder", () => {
    expect(build("/srv/harly")).toEqual(build("/srv/harly"));
    const { server, middleware, shared } = build("/home/runner/work/Harly/Harly");
    expect({ server, middleware, shared }).toEqual((({ server: a, middleware: b, shared: c }) => ({ server: a, middleware: b, shared: c }))(build("/app")));
  });

  const altered: [string, Shape, RegExp][] = [
    ["a renamed manifest loader", { manifestFile: "read-manifest.js" }, /manifests left as built/i],
    ["chunks somewhere else", { chunkPath: ".next/server/webpack/1.js" }, /Chunks .*left as built/],
  ];
  it.each(altered)("leaves %s alone and says so", (_, shape, warning) => {
    const source = { server: bundle("/srv/harly", shape), middleware: middlewareOf("/srv/harly", shape) };
    const out = optimize(source, { repository: "/srv/harly", specifiers });
    expect(out.warnings.join()).toMatch(warning);
    expect(out.done).toHaveLength(2);
    expect(() => run(out.server, out.shared, "require_1()")).not.toThrow();
  });

  it("touches nothing but the paths under an unknown wrapper", () => {
    const source = { server: bundle("/srv/harly").replaceAll("__commonJS", "__cjs"), middleware: middlewareOf("/srv/harly").replaceAll("__commonJS", "__cjs") };
    const out = optimize(source, { repository: "/srv/harly", specifiers });
    expect(out.warnings).toHaveLength(2);
    expect(out.shared).toBeUndefined();
    expect(out.server).toBe(shortenPaths([source.server], "/srv/harly")[0]);
  });

  it("goes on without a middleware bundle or manifest sections", () => {
    const out = optimize({ server: "var x=1;", middleware: undefined }, { repository: "/srv/harly", specifiers });
    expect(out.server).toBe("var x=1;");
    expect(out.done).toEqual([]);
    expect(out.warnings).toHaveLength(3);
  });

  it("keeps manifests that it cannot evaluate", () => {
    const server = bundle("/srv/harly").replace("var v1=[\"a.js\"],", "var v1=[missing],");
    const out = optimize({ server, middleware: undefined }, { repository: "/srv/harly", specifiers });
    expect(out.warnings.join()).toMatch(/manifests left as built/i);
    expect(out.server).not.toContain("__harlyManifest");
  });
});

describe("shortenPaths", () => {
  const code = (folder: string) =>
    `x("${folder}/node_modules/.pnpm/a@1_react@18/node_modules/a/i.js","${folder}/node_modules/.pnpm/a@1_react@19/node_modules/a/i.js",` +
    `"${folder}/apps/web/page.js","?file=${encodeURIComponent(`${folder}/apps/web/sitemap.ts`)}",{repoRoot:"${folder}"},"/app/settings")`;

  it("keeps two copies of a package apart and leaves routes alone", () => {
    const [short] = shortenPaths([code("/app")], "/app");
    const [first, second] = [...short!.matchAll(/\.p\/([0-9a-f]{8})\//g)].map((match) => match[1]);
    expect(first).not.toBe(second);
    expect(short).toContain('repoRoot:"/h"');
    expect(short).toContain('"/app/settings"');
  });

  it("shortens the folder in configuration written with or without spaces", () => {
    const config = (folder: string) =>
      `{"outputFileTracingRoot": "${folder}",repoRoot:"${folder}"};JSON.parse("{\\"root\\":\\"${folder}\\"}")`;
    const [short] = shortenPaths([config("/home/runner/work")], "/home/runner/work");
    expect(short).toBe(shortenPaths([config("/app")], "/app")[0]);
    expect(short).not.toContain("runner");
  });

  it("refuses a bundle that already uses a short path", () => {
    expect(() => shortenPaths([`x("/h/apps/web/a.js","/srv/apps/web/a.js")`], "/srv")).toThrow("already contains");
  });
});

describe("size report", () => {
  it("reads one upload size and no other shape", () => {
    expect(uploadSize("Total Upload: 45162.79 KiB / gzip: 1 KiB\n")).toBe(45162.79);
    expect(uploadSize("nothing")).toBeNull();
    expect(uploadSize("Total Upload: 1 KiB / g\nTotal Upload: 2 KiB / g\n")).toBeNull();
  });

  it("warns near the limit, fails past a budget or the limit and names what grew", () => {
    const baseline = { total: 50_000, parts: { "server: unpdf": 1_000 } };
    expect(sizeText(50_100, { "server: unpdf": 1_100 }, baseline).text).toMatch(/\+100 KiB {2}server: unpdf/);
    expect(sizeText(64_000, {}, undefined, { annotate: true })).toMatchObject({ failed: false });
    expect(sizeText(64_000, {}, undefined, { annotate: true }).text).toContain("::warning::");
    expect(sizeText(65_200, {}, undefined, { minimum: 512 }).failed).toBe(true);
    expect(sizeText(65_200).failed).toBe(false);
    expect(sizeText(65_537).failed).toBe(true);
    expect(sizeText(50_000, {}, undefined, { annotate: true }).text).not.toContain("::");
  });
});
