// Runs after `opennextjs-cloudflare build` and rewrites what wrangler is about to
// bundle, to keep the Worker under Cloudflare's 64 MiB limit. Three rewrites,
// none of which changes what the code does:
//
// 1. Webpack chunks that the middleware and the server both carry are moved into
//    one module. Each side still runs its own copy of the factories.
// 2. Client reference manifests (one per route) repeat the same entries. The
//    entries are stored once and each manifest is rebuilt from them, then
//    compared with the original.
// 3. Build machine paths, which Next uses as client module ids, become short ones,
//    so the size is the same from any folder.
//
// It fails the build when the output of OpenNext no longer looks as expected.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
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
  if (free.some((name) => name === "require" || (!bound.has(name) && around.some((names) => names.has(name))))) {
    return null;
  }
  if (takesFromOutside(node)) return null;
  return free.filter((name) => bound.has(name)).sort();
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
  assert(id, "The inlined manifests were not found in the server bundle.");

  const declarations = module.value.body.body.filter((node) => node.type === "VariableDeclaration");
  const declarators = declarations.flatMap((node) => node.declarations);
  const sections = declarators.filter(isSection);
  assert(sections.length, "No manifest sections found in the server bundle.");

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
            assert(declared.get(value.name) < first.start, `Manifest entry uses ${value.name} before it exists.`);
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
  assert.equal(evaluate(data(true), helper), evaluate(data(false), ""), "Rebuilt manifests differ.");

  return { code: result, sections: sections.length, entries: entries.size };
}

export function shortenPaths(code, repository) {
  const roots = ["apps", "node_modules", "packages"];
  for (const directory of roots) {
    code = code.replaceAll(`${repository}/${directory}/`, `/h/${directory}/`)
      .replaceAll(encodeURIComponent(`${repository}/${directory}/`), encodeURIComponent(`/h/${directory}/`));
  }
  // The configuration also records the folder itself.
  code = code.replace(new RegExp(
    `((?:outputFileTracingRoot|repoRoot|root)\\\\?"?:\\\\?")${repository.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\\\?")`,
    "g",
  ), "$1/h");
  // pnpm directory names carry every peer version. A digest keeps two copies of
  // a package apart, which they must be: they are different client modules.
  const seen = new Map();
  return code.replace(/node_modules\/\.pnpm\/([^/"'`\s]+)\/node_modules\//g, (_, directory) => {
    const digest = createHash("sha256").update(directory).digest("hex").slice(0, 8);
    assert(seen.get(digest) === undefined || seen.get(digest) === directory, "Path digest collision.");
    seen.set(digest, directory);
    return `node_modules/.p/${digest}/`;
  });
}

function main() {
  const chunks = shareChunks(readFileSync(serverFile, "utf8"), readFileSync(middlewareFile, "utf8"));
  const relative = (from, to) => path.relative(path.dirname(from), to).replace(/^(?!\.)/, "./");
  const manifests = shareManifestEntries(chunks.server(relative(serverFile, sharedFile)));
  const results = [
    [serverFile, manifests.code],
    [middlewareFile, chunks.middleware(relative(middlewareFile, sharedFile))],
    [sharedFile, chunks.shared],
  ];
  for (const [file, code] of results) writeFileSync(file, shortenPaths(code, root));
  console.log(`Worker bundle: ${chunks.count} chunks shared with the middleware, ` +
    `${manifests.sections} manifest sections rebuilt from ${manifests.entries} entries.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
