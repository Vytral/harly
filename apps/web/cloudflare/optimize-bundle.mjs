// Runs after `opennextjs-cloudflare build` and rewrites what wrangler is about to
// bundle, to keep the Worker under Cloudflare's 64 MiB limit. Four rewrites,
// none of which changes what the code does:
//
// 1. Webpack chunks that the middleware and the server both carry are moved into
//    one module. Each side still runs its own copy of the factories.
//    Checked: the two copies minify to the same text.
// 2. Client reference manifests (one per route) repeat the same entries. The
//    entries are stored once and each manifest is rebuilt from them.
//    Checked: the rebuilt manifests are evaluated and equal the originals.
// 3. Build machine paths, which Next uses as client module ids, become short
//    ones, so the size is the same from any folder.
//    Checked: putting the long paths back gives the original bytes.
// 4. Next compiles one library once per webpack layer. Module factories that
//    differ only in the large integers they use (the modules they import) are
//    written once, with those passed in. Every module id keeps its own
//    instance. A factory that reads anything declared around it, uses `eval` or
//    `require`, or is an arrow using `this` or `arguments`, stays where it is.
//    Checked: each template, filled with a copy's integers, minifies to the same
//    text as that copy and holds the same integers in the same places.
//
// It only reads and writes files under `.open-next`: no network, and the same
// input gives the same output.
//
// A rewrite that does not recognise what it finds, or that fails its own check,
// leaves that part as OpenNext built it and prints a warning. It never fails the
// build: `check:workers` decides whether the result is small enough.
//
// After updating @opennextjs/cloudflare, next, webpack, esbuild or wrangler,
// read the output of a build. A warning from this script, or a jump in
// `check:workers`, means one of these changed shape:
//   - esbuild wraps CommonJS modules as `var x = __commonJS({ "path"(...) {} })`
//   - both bundles keep webpack chunks under `.next/server/chunks/`
//   - OpenNext inlines the manifests into next's `load-manifest*.js` as
//     top-level objects of objects
//   - client module ids are absolute paths under the repository
// Then run the app in workerd (`wrangler dev`) before deploying: the checks
// above prove the text is equivalent, not that the build is healthy.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { transformSync } from "esbuild";

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.join(app, "../..");
const output = path.join(app, ".open-next");
const serverFile = path.join(output, "server-functions/default/apps/web/handler.mjs");
const middlewareFile = path.join(output, "middleware/handler.mjs");
const sharedFile = path.join(output, "shared-chunks.mjs");
const factoriesFile = path.join(output, "shared-modules.mjs");

/** Visits every node of a syntax tree; `visit` returns false to skip the children. */
function walk(node, visit) {
  if (visit(node) === false) return;
  for (const value of Object.values(node)) {
    for (const child of Array.isArray(value) ? value : [value]) {
      if (typeof child?.type === "string") walk(child, visit);
    }
  }
}

// A bundle's syntax tree takes close to 2 GB: parse each once per step and let
// go of it before the next one.
const parseModule = (code) => parse(code, { ecmaVersion: "latest", sourceType: "module" });

/** The CommonJS modules esbuild wrapped, by their path inside the bundle. */
function commonJsModules(tree) {
  const modules = new Map();
  for (const statement of tree.body) {
    if (statement.type !== "VariableDeclaration") continue;
    for (const { init } of statement.declarations) {
      if (init?.type !== "CallExpression" || init.callee.name !== "__commonJS") continue;
      const property = init.arguments[0]?.properties?.[0];
      if (typeof property?.key.value !== "string") continue;
      const id = property.key.value.replace(/^\.open-next\/(server-functions\/default|middleware)\//, "");
      modules.set(id, property);
    }
  }
  return modules;
}

function splice(code, edits) {
  let result = "";
  let position = 0;
  for (const [start, end, text] of edits.sort((a, b) => a[0] - b[0])) {
    result += code.slice(position, start) + text;
    position = end;
  }
  return result + code.slice(position);
}

/** Names a factory reads without declaring them. Errs on the side of reporting more. */
function freeNames(node) {
  const declared = new Set();
  const used = new Set();
  const declare = (pattern) => walk(pattern, (child) => {
    if (child.type === "Identifier") declared.add(child.name);
    if (child.type === "AssignmentPattern") { declare(child.left); walk(child.right, visit); return false; }
    if (child.type === "Property") { if (child.computed) walk(child.key, visit); declare(child.value); return false; }
  });
  const visit = (child) => {
    if (child.type === "Identifier") used.add(child.name);
    if (child.type === "MemberExpression" && !child.computed) { walk(child.object, visit); return false; }
    if (["Property", "MethodDefinition", "PropertyDefinition"].includes(child.type) && !child.computed) {
      if (child.value) walk(child.value, visit);
      return false;
    }
    if (["LabeledStatement", "BreakStatement", "ContinueStatement", "MetaProperty"].includes(child.type)) {
      if (child.body) walk(child.body, visit);
      return false;
    }
    if (child.type === "VariableDeclarator") declare(child.id);
    if (/Function/.test(child.type)) { if (child.id) declare(child.id); child.params.forEach(declare); }
    if (/^Class/.test(child.type) && child.id) declare(child.id);
    if (child.type === "CatchClause" && child.param) declare(child.param);
  };
  walk(node, visit);
  return [...used].filter((name) => !declared.has(name));
}

/** What the bundles import at the top, which shadows the globals of the same name. */
function importedNames(...bundles) {
  const names = bundles.flatMap((code) => [...code.matchAll(/^import\s*\{([^}]*)\}\s*from\s*"[^"]+";?/gm)]
    .flatMap(([, list]) => list.split(",").map((name) => name.trim().split(/\s+as\s+/).at(-1))));
  // `Buffer` is the global under either name, so nothing has to be passed.
  return new Set(names.filter((name) => name && name !== "Buffer"));
}

const isFunction = (node) => /^(Arrow)?Function(Expression|Declaration)$|^ArrowFunctionExpression$/.test(node.type);

/** What a function, or a module, declares itself, leaving out its nested functions. */
function declaredIn(scope) {
  const names = new Set();
  const declare = (pattern) => walk(pattern, (node) => { if (node.type === "Identifier") names.add(node.name); });
  if (scope.params) scope.params.forEach(declare);
  walk(scope.body, (node) => {
    if (node.type === "VariableDeclarator") declare(node.id);
    if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id) declare(node.id);
    if (node.type === "CatchClause" && node.param) declare(node.param);
    // `node:buffer` exports the very object that is the global `Buffer`.
    if (node.type === "ImportDeclaration") {
      for (const { local } of node.specifiers) {
        if (!(local.name === "Buffer" && node.source.value === "node:buffer")) declare(local);
      }
    }
    return !isFunction(node);
  });
  return names;
}

/** `this` or `arguments` that an arrow function takes from around it. */
function takesFromOutside(node) {
  let found = false;
  walk(node, (child) => {
    if (child.type === "ThisExpression" || (child.type === "Identifier" && child.name === "arguments")) found = true;
    return child.type === "ArrowFunctionExpression" || !isFunction(child);
  });
  return node.type === "ArrowFunctionExpression" && found;
}

/**
 * The imports a factory reads, which each bundle then passes to the shared copy
 * so that it keeps using its own. `null` when the factory cannot leave its
 * bundle: it reads something else declared around it, or uses `require`. Any
 * other name it does not declare is a global, the same from every module.
 *
 * `around` holds the names declared by each scope that encloses the factory.
 */
function bindings(node, bound, around) {
  const free = freeNames(node);
  if (free.some((name) => name === "require" || name === "eval" ||
      (!bound.has(name) && around.some((names) => names.has(name))))) {
    return null;
  }
  if (takesFromOutside(node)) return null;
  return free.filter((name) => bound.has(name)).sort();
}

/** Visits every node together with the names declared by the scopes around it. */
function walkScopes(node, around, visit) {
  walk(node, (child) => {
    if (visit(child, around) === false) return false;
    if (child !== node && isFunction(child)) {
      walkScopes(child, [...around, declaredIn(child)], visit);
      return false;
    }
  });
}

/**
 * esbuild renames locals to avoid collisions, differently in each of the two
 * bundles. Minifying both takes those names out of the comparison.
 */
const canonical = (source) => transformSync(`export default function${source}`, { minify: true }).code;

export function shareChunks(server, middleware) {
  const bound = importedNames(server, middleware);
  const serverTree = parseModule(server);
  const middlewareTree = parseModule(middleware);
  const serverModules = commonJsModules(serverTree);
  const around = [declaredIn(serverTree), declaredIn(middlewareTree)];
  const shared = [];
  const serverEdits = [];
  const middlewareEdits = [];
  for (const [id, property] of commonJsModules(middlewareTree)) {
    const twin = serverModules.get(id);
    if (!id.includes("/.next/server/chunks/") || !twin) continue;
    const source = middleware.slice(property.value.start, property.value.end);
    // The twin reads the same names, so what either bundle declares counts.
    const uses = bindings(property.value, bound, around);
    if (!uses) continue;
    if (canonical(server.slice(twin.value.start, twin.value.end)) !== canonical(source)) continue;
    const name = `chunk${shared.length}`;
    shared.push(`export const ${name}=(${uses})=>function${source};`);
    for (const [edits, { start, end, key }, code] of [
      [serverEdits, twin, server],
      [middlewareEdits, property, middleware],
    ]) {
      edits.push([start, end, `${code.slice(key.start, key.end)}:__shared_${name}(${uses})`]);
    }
  }
  const importFrom = (specifier) => shared.length
    ? `import{${shared.map((_, index) => `chunk${index} as __shared_chunk${index}`)}}from${JSON.stringify(specifier)};\n`
    : "";
  return {
    count: shared.length,
    shared: `${shared.join("\n")}\n`,
    server: (specifier) => importFrom(specifier) + splice(server, serverEdits),
    middleware: (specifier) => importFrom(specifier) + splice(middleware, middlewareEdits),
  };
}

/** Objects of objects declared side by side: the manifest sections OpenNext lifted out. */
function isSection({ id, init }) {
  return id.type === "Identifier" && init?.type === "ObjectExpression" && init.properties.length > 0 &&
    init.properties.every((property) => property.type === "Property" && !property.computed &&
      property.kind === "init" && property.value.type === "ObjectExpression" &&
      (property.key.value ?? property.key.name) !== "__proto__");
}

export function shareManifestEntries(server) {
  const [id, module] = [...commonJsModules(parseModule(server))]
    .find(([path]) => /\/next\/dist\/server\/load-manifest(\.external)?\.js$/.test(path)) ?? [];
  assert(id, "the inlined manifests were not found in the server bundle.");

  const declarations = module.value.body.body.filter((node) => node.type === "VariableDeclaration");
  const declarators = declarations.flatMap((node) => node.declarations);
  const sections = declarators.filter(isSection);
  assert(sections.length, "no manifest sections were found in the server bundle.");

  const entries = new Map();
  const edits = sections.map(({ init }) => {
    const indexes = init.properties.map((property) => {
      const entry = `[${JSON.stringify(property.key.value ?? property.key.name)},${server.slice(property.value.start, property.value.end)}]`;
      if (!entries.has(entry)) entries.set(entry, entries.size);
      return entries.get(entry);
    });
    return [init.start, init.end, `__harlyManifest([${indexes}])`];
  });
  const helper = "function __harlyManifest(i){return Object.fromEntries(i.map(n=>__harlyEntries[n]))}";
  const table = `__harlyEntries=[${[...entries.keys()]}],`;
  const first = sections[0];

  // The table is declared just before the first section, so everything its
  // entries point to has to be declared earlier than that.
  const declared = new Map(declarators.map((node) => [node.id.name, node.start]));
  for (const { init } of sections) {
    walk(init, (node) => {
      if (node.type === "Property") {
        walk(node.value, (value) => {
          if (value.type === "Identifier" && declared.has(value.name)) {
            assert(declared.get(value.name) < first.start, `a manifest entry uses ${value.name} before it exists.`);
          }
          return value.type !== "Property" || (walk(value.value, () => {}), false);
        });
        return false;
      }
    });
  }

  const bodyStart = module.value.body.start + 1;
  const directive = /^\s*"use strict";/.exec(server.slice(bodyStart, bodyStart + 40))?.[0].length ?? 0;
  const result = splice(server, [
    [bodyStart + directive, bodyStart + directive, helper],
    [first.start, first.start, table],
    ...edits,
  ]);

  const evaluate = (code, extra) => new Function(
    `${extra};${code};return JSON.stringify([${sections.map((node) => node.id.name)}])`,
  )();
  const data = (replaced) => declarators
    .filter((node) => sections.includes(node) || ["ArrayExpression", "Literal"].includes(node.init?.type))
    .map((node) => {
      const index = sections.indexOf(node);
      const value = replaced && index >= 0 ? edits[index][2] : server.slice(node.init.start, node.init.end);
      return `${replaced && node === first ? `var ${table.slice(0, -1)};` : ""}var ${node.id.name}=${value}`;
    })
    .join(";");
  // Not `assert.equal`: its message would print megabytes of manifest.
  assert(evaluate(data(true), helper) === evaluate(data(false), ""), "the rebuilt manifests differ from the originals.");

  return { code: result, sections: sections.length, entries: entries.size };
}

/** The module numbers, and any other large integer, that can become a parameter. */
function integers(node) {
  const found = [];
  const keys = new Set();
  walk(node, (child) => {
    if (child.type === "Property" && !child.computed) keys.add(child.key);
    if (child.type === "Literal" && typeof child.value === "number" && Number.isInteger(child.value) &&
        child.value >= 100 && !keys.has(child)) found.push(child);
  });
  return found.sort((a, b) => a.start - b.start);
}

/** `source` with the integers at `literals` rewritten, offsets relative to `base`. */
const replaceIntegers = (source, base, literals, text) => splice(source, literals
  .map((literal, index) => [literal.start - base, literal.end - base, text(literal, index)])
  .filter(([, , replacement]) => replacement !== undefined));

/**
 * Equal outputs mean two factories are the same code around different integers:
 * each integer becomes a name of its own, so esbuild cannot merge or fold any.
 * Different outputs only mean the copies stay as they are.
 */
function shape(source, base, literals) {
  const blank = replaceIntegers(source, base, literals, (_, index) => `__harlyId${index}`);
  return transformSync(`export default ${blank}`, { minify: true }).code;
}

export function shareModules(files, { minimumLength = 300, bound = importedNames(...files) } = {}) {
  // A cheap grouping first: only factories that look alike go through esbuild.
  const candidates = new Map();
  files.forEach((code, file) => {
    const tree = parseModule(code);
    walkScopes(tree, [declaredIn(tree)], (node, around) => {
      if (node.type !== "Property" || node.computed || node.method || typeof node.key.value !== "number") return;
      const { value } = node;
      if (!["ArrowFunctionExpression", "FunctionExpression"].includes(value.type) || value.params.length > 3) return;
      if (value.end - value.start < minimumLength) return;
      // Moved to another module it can only reach globals, and `require` would
      // be resolved differently there.
      const uses = bindings(value, bound, around);
      if (!uses) return;
      const source = code.slice(value.start, value.end);
      const look = source.replace(/[A-Za-z_$][\w$]*/g, "i").replace(/\d{3,}/g, "n");
      const alike = candidates.get(look) ?? [];
      alike.push({ file, source, start: value.start, end: value.end, literals: integers(value), uses });
      candidates.set(look, alike);
      return false;
    });
  });

  const groups = new Map();
  for (const alike of candidates.values()) {
    if (alike.length < 2) continue;
    for (const copy of alike) {
      const key = shape(copy.source, copy.start, copy.literals);
      const group = groups.get(key) ?? [];
      group.push(copy);
      groups.set(key, group);
    }
  }

  const edits = files.map(() => []);
  const used = files.map(() => new Set());
  const templates = [];
  for (const [key, group] of groups) {
    if (group.length < 2) continue;
    const [first] = group;
    assert(group.every((copy) => copy.literals.length === first.literals.length));
    const varying = first.literals.map((_, index) =>
      group.some((copy) => copy.literals[index].value !== first.literals[index].value));
    const parameters = new Map();
    varying.forEach((differs, index) => { if (differs) parameters.set(index, parameters.size); });
    const template = replaceIntegers(first.source, first.start, first.literals,
      (_, index) => parameters.has(index) ? `__harlyIds[${parameters.get(index)}]` : undefined);
    const name = `__harlyModule${templates.length}`;
    const extra = first.uses.map((used) => `,${used}`).join("");
    templates.push(`export const ${name}=(__harlyIds${extra})=>${template};`);
    for (const copy of group) {
      const values = [...parameters.keys()].map((index) => copy.literals[index].value);
      // What the template builds for this copy is the code of this copy, with
      // the same integers in the same places.
      const rebuilt = replaceIntegers(first.source, first.start, first.literals,
        (_, index) => parameters.has(index) ? String(values[parameters.get(index)]) : undefined);
      const literals = integers(parse(`0,${rebuilt}`, { ecmaVersion: "latest" }));
      assert(shape(`0,${rebuilt}`.slice(2), 2, literals) === key &&
        literals.every((literal, index) => literal.value === copy.literals[index].value),
      "A shared module differs from the one it replaces.");
      edits[copy.file].push([copy.start, copy.end, `${name}([${values}]${extra})`]);
      used[copy.file].add(name);
    }
  }

  return {
    templates: templates.length,
    copies: edits.reduce((total, list) => total + list.length, 0),
    shared: `${templates.join("\n")}\n`,
    files: files.map((code, file) => (specifiers) => (used[file].size
      ? `import{${[...used[file]]}}from${JSON.stringify(specifiers)};\n`
      : "") + splice(code, edits[file])),
  };
}

const directories = ["apps", "node_modules", "packages"];
// The configuration also records the folder itself.
const rootSetting = "((?:outputFileTracingRoot|repoRoot|root)\\\\?\"?:\\s*\\\\?\")";
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Shortens the build folder in every file at once: they exchange these paths as
 * module ids, so either all of them change or none does.
 */
export function shortenPaths(files, repository) {
  const setting = new RegExp(`${rootSetting}/h(?=\\\\?")`);
  const taken = ["node_modules/.p/", ...directories.flatMap((directory) =>
    [`/h/${directory}/`, encodeURIComponent(`/h/${directory}/`)])];
  assert(!files.some((code) => taken.some((mark) => code.includes(mark)) || setting.test(code)),
    "the bundle already contains one of the short paths.");

  // pnpm directory names carry every peer version. A digest keeps two copies of
  // a package apart, which they must be: they are different client modules.
  const packages = new Map();
  const result = files.map((original) => {
    let code = original;
    for (const directory of directories) {
      const long = `${repository}/${directory}/`;
      code = code.replaceAll(long, `/h/${directory}/`)
        .replaceAll(encodeURIComponent(long), encodeURIComponent(`/h/${directory}/`));
    }
    code = code.replace(new RegExp(`${rootSetting}${literal(repository)}(?=\\\\?")`, "g"), "$1/h");
    return code.replace(/node_modules\/\.pnpm\/([^/"'`\s]+)\/node_modules\//g, (_, directory) => {
      const digest = createHash("sha256").update(directory).digest("hex").slice(0, 8);
      assert(!packages.has(digest) || packages.get(digest) === directory, "two packages have the same digest.");
      packages.set(digest, directory);
      return `node_modules/.p/${digest}/`;
    });
  });

  result.forEach((code, index) => {
    let restored = code.replace(/node_modules\/\.p\/([0-9a-f]{8})\//g,
      (_, digest) => `node_modules/.pnpm/${packages.get(digest)}/node_modules/`);
    restored = restored.replace(new RegExp(`${rootSetting}/h(?=\\\\?")`, "g"), `$1${repository}`);
    for (const directory of directories) {
      const long = `${repository}/${directory}/`;
      restored = restored.replaceAll(`/h/${directory}/`, long)
        .replaceAll(encodeURIComponent(`/h/${directory}/`), encodeURIComponent(long));
    }
    assert(restored === files[index], "putting the build folder back does not give the original.");
  });
  return result;
}

/**
 * The three rewrites on the two bundles, without touching the disk. `middleware`
 * may be missing. Returns the new text of each file and what was left alone.
 */
export function optimize({ server, middleware }, { repository, specifiers }) {
  const result = { server, middleware, shared: undefined, factories: undefined, done: [], warnings: [] };
  const attempt = (name, rewrite) => {
    try {
      result.done.push(rewrite());
    } catch (error) {
      result.warnings.push(`${name} left as built: ${String(error.message).split("\n")[0].slice(0, 200)}`);
    }
  };

  attempt("Chunks shared with the middleware", () => {
    assert(result.middleware, "there is no middleware bundle.");
    const chunks = shareChunks(result.server, result.middleware);
    assert(chunks.count, "no webpack chunk was found in both bundles.");
    const rewritten = {
      server: chunks.server(specifiers.server),
      middleware: chunks.middleware(specifiers.middleware),
      shared: chunks.shared,
    };
    // The server bundle is parsed below, by the next rewrite or for this one.
    parseModule(rewritten.middleware);
    parseModule(rewritten.shared);
    Object.assign(result, rewritten);
    return `${chunks.count} chunks shared with the middleware`;
  });

  let parsed = false;
  attempt("Client reference manifests", () => {
    const manifests = shareManifestEntries(result.server);
    parseModule(manifests.code);
    result.server = manifests.code;
    parsed = true;
    return `${manifests.sections} manifest sections rebuilt from ${manifests.entries} entries`;
  });

  if (result.shared !== undefined && !parsed) {
    try {
      parseModule(result.server);
    } catch {
      Object.assign(result, { server, middleware, shared: undefined, done: [] });
      result.warnings.push("Chunks shared with the middleware left as built: the result is not valid JavaScript.");
    }
  }

  attempt("Build paths", () => {
    const names = ["server", "middleware", "shared"].filter((name) => result[name] !== undefined);
    const short = shortenPaths(names.map((name) => result[name]), repository);
    assert(short[0] !== result.server, "the server bundle does not mention the build folder.");
    names.forEach((name, index) => { result[name] = short[index]; });
    return "build paths shortened";
  });

  // After the paths: what gets grouped must not depend on the build folder.
  attempt("Repeated module factories", () => {
    const names = ["server", "shared"].filter((name) => result[name] !== undefined);
    const modules = shareModules(names.map((name) => result[name]), { bound: importedNames(result.server) });
    assert(modules.copies, "no factory is repeated.");
    const rewritten = modules.files.map((rewrite, index) => rewrite(specifiers.factories[names[index]]));
    for (const code of [...rewritten, modules.shared]) parseModule(code);
    names.forEach((name, index) => { result[name] = rewritten[index]; });
    result.factories = modules.shared;
    return `${modules.copies} module copies written as ${modules.templates}`;
  });

  return result;
}

function main() {
  const warn = (message) => console.warn(
    process.env.GITHUB_ACTIONS === "true" ? `::warning::${message}` : `WARNING: ${message}`,
  );
  if (!existsSync(serverFile)) {
    warn(`Worker bundle left as built: ${path.relative(app, serverFile)} does not exist.`);
    return;
  }
  const started = Date.now();
  const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : undefined);
  const relative = (from, to) => path.relative(path.dirname(from), to).replace(/^(?!\.)/, "./");
  const specifier = (from) => relative(from, sharedFile);
  const result = optimize(
    { server: read(serverFile), middleware: read(middlewareFile) },
    {
      repository: root,
      specifiers: {
        server: specifier(serverFile),
        middleware: specifier(middlewareFile),
        factories: { server: relative(serverFile, factoriesFile), shared: relative(sharedFile, factoriesFile) },
      },
    },
  );

  // Everything is written aside first and then renamed, the shared module before
  // the bundles that import it: stopping half way leaves a bundle that works.
  const files = [[factoriesFile, result.factories], [sharedFile, result.shared],
    [middlewareFile, result.middleware], [serverFile, result.server]]
    .filter(([, code]) => code !== undefined);
  for (const [file, code] of files) writeFileSync(`${file}.tmp`, code);
  for (const [file] of files) renameSync(`${file}.tmp`, file);

  for (const message of result.warnings) warn(message);
  console.log(`Worker bundle: ${result.done.join(", ") || "nothing rewritten"}. ` +
    `${Math.round((Date.now() - started) / 1000)} s, peak memory ${Math.round(process.resourceUsage().maxRSS / 1024)} MiB.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
