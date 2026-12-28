// The Worker build rewrites its bundle to fit Cloudflare's size limit
// (cloudflare/optimize-bundle.mjs). A rewrite must not change what runs, and
// must leave alone what it does not recognise.
import { describe, expect, it } from "vitest";

import { optimize, shareModules, shortenPaths } from "../../cloudflare/optimize-bundle.mjs";
import { describe as sizeText, uploadSize } from "../../cloudflare/size-report.mjs";

const specifiers = {
  server: "./shared.mjs",
  middleware: "./shared.mjs",
  factories: { server: "./shared-modules.mjs", shared: "./shared-modules.mjs" },
};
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

  it("runs the same after the rewrites", () => {
    const out = build("/srv/harly");
    expect(out.warnings).toEqual([expect.stringContaining("no factory is repeated")]);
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
    expect(out.warnings).toHaveLength(3);
    expect(out.shared).toBeUndefined();
    expect(out.server).toBe(shortenPaths([source.server], "/srv/harly")[0]);
  });

  it("goes on without a middleware bundle or manifest sections", () => {
    const out = optimize({ server: "var x=1;", middleware: undefined }, { repository: "/srv/harly", specifiers });
    expect(out.server).toBe("var x=1;");
    expect(out.done).toEqual([]);
    expect(out.warnings).toHaveLength(4);
  });

  it("keeps manifests that it cannot evaluate", () => {
    const server = bundle("/srv/harly").replace("var v1=[\"a.js\"],", "var v1=[missing],");
    const out = optimize({ server, middleware: undefined }, { repository: "/srv/harly", specifiers });
    expect(out.warnings.join()).toMatch(/manifests left as built/i);
    expect(out.server).not.toContain("__harlyManifest");
  });
});

/**
 * Factories in a bundle, run by a small stand-in for webpack's runtime: cached
 * instances, `c.d` for exports, the same for both the original and the rewrite.
 */
describe("shareModules", () => {
  const pad = "b.pad=1;".repeat(40);
  const bundleOf = (factories: Record<number, string>, around = "") =>
    `${around}var modules={${Object.entries(factories).map(([id, factory]) => `${id}:${factory}`).join(",")}};`;

  function load(code: string) {
    const modules = run(code.replace(/^import\{[^}]*\}from"\.\/shared-modules[^"]*";\n/gm, ""), undefined, "modules") as Record<number, (module: unknown, exports: unknown, load: unknown) => void>;
    const cache: Record<number, { exports: Record<string, unknown> }> = {};
    const require = (id: number): Record<string, unknown> => {
      if (cache[id]) return cache[id]!.exports;
      const holder = (cache[id] = { exports: {} as Record<string, unknown> });
      modules[id]!.call(holder.exports, holder, holder.exports, require);
      return holder.exports;
    };
    return require;
  }

  /** The rewrite as wrangler would join it: the templates ahead of the bundle. */
  function rewrite(source: string) {
    const result = shareModules([source], { minimumLength: 100 });
    const code = `${result.shared.replace(/^export const /gm, "const ")}${result.files[0]!("./shared-modules.mjs").replace(/^import\{[^}]*\}from"\.\/shared-modules\.mjs";\n/gm, "")}`;
    return { ...result, code };
  }

  const both = (source: string, probe: (require: (id: number) => Record<string, unknown>) => unknown) => {
    const after = rewrite(source);
    expect(probe(load(after.code))).toEqual(probe(load(source)));
    return after;
  };

  const importer = (dependency: number, local = "value") =>
    `(a,b,c)=>{const ${local}=c(${dependency});b.read=()=>[${local}.name,100];${pad}}`;
  const leaf = (name: string) => `(a,b,c)=>{b.name="${name}";}`;

  it("writes factories that differ only in their imports once, each with its own instance", () => {
    const source = bundleOf({ 725: importer(1111), 900: importer(2222, "value2"), 1111: leaf("one"), 2222: leaf("two") });
    const after = both(source, (require) => [require(725).read, require(900).read].map((read) => (read as () => unknown)()));
    expect(after).toMatchObject({ templates: 1, copies: 2 });
    const require = load(after.code);
    expect(require(725)).not.toBe(require(900));
  });

  it("keeps apart factories that differ in more than import numbers", () => {
    const other = `(a,b,c)=>{const value=c(2222);b.read=()=>[value.name,100,"more"];${pad}}`;
    expect(rewrite(bundleOf({ 725: importer(1111), 900: other })).copies).toBe(0);
  });

  it("does not take numbers inside strings for module numbers", () => {
    const named = (label: string) => `(a,b,c)=>{b.read=()=>"${label}";b.load=()=>c(1111);${pad}}`;
    expect(rewrite(bundleOf({ 725: named("module 4444"), 900: named("module 5555") })).copies).toBe(0);
  });

  it("keeps numeric property keys, and passes the numbers that are values", () => {
    const table = (key: number) => `(a,b,c)=>{b.table={${key}:c(1111)};${pad}}`;
    expect(rewrite(bundleOf({ 725: table(4444), 900: table(5555) })).copies).toBe(0);
    const cases = (value: number) => `(a,b,c)=>{b.is=(n)=>{switch(n){case ${value}:return -${value};default:return 0}};${pad}}`;
    const after = both(bundleOf({ 725: cases(4444), 900: cases(5555) }), (require) =>
      [725, 900].map((id) => [4444, 5555].map((n) => (require(id).is as (n: number) => number)(n))));
    expect(after.copies).toBe(2);
  });

  it("leaves an arrow that takes `this` or `arguments` from around it", () => {
    for (const word of ["this", "arguments"]) {
      const factory = (dependency: number) => `(a,b,c)=>{b.read=()=>[${word},c(${dependency})];${pad}}`;
      expect(rewrite(bundleOf({ 725: factory(1111), 900: factory(2222) })).copies).toBe(0);
    }
  });

  it("moves a function with its own `this` and keeps it", () => {
    const factory = (dependency: number) => `function(a,b,c){this.kind="own";b.from=c(${dependency}).name;${pad}}`;
    const source = bundleOf({ 725: factory(1111), 900: factory(2222), 1111: leaf("one"), 2222: leaf("two") });
    expect(both(source, (require) => [require(725), require(900)]).copies).toBe(2);
  });

  it("keeps strict mode", () => {
    const factory = (dependency: number) =>
      `(a,b,c)=>{"use strict";b.strict=(function(){return this===void 0})();b.from=c(${dependency}).name;${pad}}`;
    const source = bundleOf({ 725: factory(1111), 900: factory(2222), 1111: leaf("one"), 2222: leaf("two") });
    const after = both(source, (require) => [require(725), require(900)]);
    expect(after.shared).toContain('"use strict"');
  });

  it("keeps async modules waiting for what they wait for", async () => {
    const factory = (dependency: number) =>
      `(a,b,c)=>{b.ready=(async()=>{const value=await Promise.resolve(c(${dependency}));return value.name})();${pad}}`;
    const source = bundleOf({ 725: factory(1111), 900: factory(2222), 1111: leaf("one"), 2222: leaf("two") });
    const after = rewrite(source);
    const require = load(after.code);
    expect(await Promise.all([require(725).ready, require(900).ready])).toEqual(["one", "two"]);
    expect(after.copies).toBe(2);
  });

  it("keeps circular imports seeing each other as they did", () => {
    const circular = (other: number) =>
      `(a,b,c)=>{b.self=${other === 900 ? 725 : 900};const peer=c(${other});b.peerSelf=()=>peer.self;b.seenAtLoad=peer.self;${pad}}`;
    const source = bundleOf({ 725: circular(900), 900: circular(725) });
    both(source, (require) => [require(725).seenAtLoad, require(900).seenAtLoad, (require(725).peerSelf as () => unknown)(), (require(900).peerSelf as () => unknown)()]);
  });

  it("leaves a factory that reads something around it, or evaluates text", () => {
    const reads = `(a,b,c)=>{b.read=()=>around+c(1111);${pad}}`;
    expect(rewrite(bundleOf({ 725: reads, 900: reads }, "var around=1;")).copies).toBe(0);
    const evaluates = `(a,b,c)=>{b.read=(text)=>eval(text);${pad}}`;
    expect(rewrite(bundleOf({ 725: evaluates, 900: evaluates })).copies).toBe(0);
  });

  it("is a function of its input, and of no folder", () => {
    const folder = (root: string) =>
      bundleOf({
        725: `(a,b,c)=>{b.path="${root}/apps/web/a.js";b.value=c(1111);${pad}}`,
        900: `(a,b,c)=>{b.path="${root}/apps/web/a.js";b.value=c(2222);${pad}}`,
      });
    const rewritten = (root: string) =>
      optimize({ server: folder(root), middleware: undefined }, { repository: root, specifiers });
    expect(rewritten("/srv/harly")).toEqual(rewritten("/srv/harly"));
    const [a, b] = [rewritten("/srv/harly"), rewritten("/home/runner/work/Harly/Harly")];
    expect([a.server, a.factories]).toEqual([b.server, b.factories]);
    expect(a.factories).toContain("__harlyModule0");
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
