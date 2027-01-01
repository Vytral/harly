/**
 * Which message namespaces the browser needs, read from the source: every
 * route's client components, imports followed. Used by the test that keeps
 * `client-namespaces.json` right and by the script that writes it; never
 * imported by the app.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const SRC = path.resolve(__dirname, "..");
const APP = path.join(SRC, "app");
/** The files Next renders around a page, at every level above it. */
const SHELL = ["layout", "template", "loading", "error", "not-found", "default"];

type Module = {
  directive: "client" | "server" | null;
  imports: string[];
  /** Namespaces read with `useTranslations`, or why they cannot be told. */
  namespaces: string[];
  problems: string[];
  scope: string | null;
};

const modules = new Map<string, Module>();

function resolve(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? path.join(SRC, specifier.slice(2))
    : specifier.startsWith(".")
      ? path.resolve(path.dirname(from), specifier)
      : null;
  if (!base) return null;
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")];
  return candidates.find((file) => /\.tsx?$/.test(file) && existsSync(file) && statSync(file).isFile()) ?? null;
}

export function readModule(file: string, text = readFileSync(file, "utf8")): Module {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const first = source.statements[0];
  const directive =
    first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression)
      ? first.expression.text === "use client" ? "client" : first.expression.text === "use server" ? "server" : null
      : null;
  const found: Module = { directive, imports: [], namespaces: [], problems: [], scope: null };
  const hooks = new Set<string>();
  /** `const NS = "…"` and `{ namespace: "…" }`, for a hook given a name. */
  const named = new Map<string, string[]>();
  const calls: ts.CallExpression[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : null;
      const typeOnly = clause?.isTypeOnly || (!!bindings && !clause?.name && bindings.length > 0 && bindings.every((b) => b.isTypeOnly));
      if (!typeOnly) found.imports.push(node.moduleSpecifier.text);
      if (node.moduleSpecifier.text === "next-intl") {
        for (const binding of bindings ?? []) {
          const name = (binding.propertyName ?? binding.name).text;
          if (name === "useTranslations" && !binding.isTypeOnly) hooks.add(binding.name.text);
          if (name === "useMessages") found.problems.push("useMessages reads the whole catalog");
        }
      }
      return;
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && !node.isTypeOnly) {
      found.imports.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [target] = node.arguments;
      if (target && ts.isStringLiteral(target)) found.imports.push(target.text);
    }
    if ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) && ts.isIdentifier(node.name) && node.initializer) {
      const value = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer;
      if (ts.isStringLiteral(value)) named.set(node.name.text, [...(named.get(node.name.text) ?? []), value.text]);
    }
    if (ts.isIdentifier(node) && hooks.has(node.text) && !ts.isImportSpecifier(node.parent)) {
      if (ts.isCallExpression(node.parent) && node.parent.expression === node) calls.push(node.parent);
      else if (!ts.isTypeQueryNode(node.parent)) found.problems.push("useTranslations is passed around instead of called");
    }
    if (ts.isJsxOpeningElement(node) && node.tagName.getText() === "ClientMessages") {
      for (const attribute of node.attributes.properties) {
        if (ts.isJsxAttribute(attribute) && attribute.name.getText() === "scope" && attribute.initializer && ts.isStringLiteral(attribute.initializer)) {
          found.scope = attribute.initializer.text;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  for (const call of calls) {
    const [argument] = call.arguments;
    if (argument && (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument))) {
      found.namespaces.push(argument.text);
    } else if (argument && ts.isTemplateExpression(argument) && argument.head.text.includes(".")) {
      found.namespaces.push(argument.head.text.slice(0, argument.head.text.lastIndexOf(".")));
    } else if (argument && ts.isIdentifier(argument) && named.has(argument.text)) {
      found.namespaces.push(...named.get(argument.text)!);
    } else {
      found.problems.push(`${call.getText()} does not say which namespace it reads`);
    }
  }
  return found;
}

function load(file: string) {
  let found = modules.get(file);
  if (!found) modules.set(file, (found = readModule(file)));
  return found;
}

/** Every module the browser runs, among those these files render. */
export function clientModules(): string[] {
  const found = new Set<string>();
  clientNamespaces([path.join(APP, "layout.tsx"), path.join(APP, "not-found.tsx"), ...pages(APP).flatMap((page) => [page, ...above(page)])], new Set(), found);
  return [...found];
}

/** The layouts and boundaries around a page. */
function above(page: string) {
  const files: string[] = [];
  for (let dir = path.dirname(page); dir !== APP; dir = path.dirname(dir)) files.push(...shellOf(dir));
  return files;
}

/** Namespaces read by the client components these files render. */
function clientNamespaces(entries: string[], problems: Set<string>, modulesRun = new Set<string>()) {
  const seen = new Set<string>();
  const namespaces = new Set<string>();
  const stack = entries.map((file) => ({ file, client: false }));
  while (stack.length) {
    const next = stack.pop()!;
    const found = load(next.file);
    // A server action is called, not rendered.
    if (found.directive === "server") continue;
    const client = next.client || found.directive === "client";
    const key = `${client}:${next.file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (client) {
      modulesRun.add(next.file);
      found.namespaces.forEach((namespace) => namespaces.add(namespace));
      found.problems.forEach((problem) => problems.add(`${path.relative(SRC, next.file)}: ${problem}`));
    }
    for (const specifier of found.imports) {
      const file = resolve(next.file, specifier);
      if (file) stack.push({ file, client });
    }
  }
  return namespaces;
}

const shellOf = (dir: string) =>
  SHELL.map((name) => path.join(dir, `${name}.tsx`)).filter((file) => existsSync(file));

function pages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? pages(path.join(dir, entry.name))
      : entry.name === "page.tsx" ? [path.join(dir, entry.name)] : [],
  );
}

/** Drops a namespace whose parent is already there. */
const minimal = (namespaces: Set<string>) =>
  [...namespaces]
    .filter((name) => !name.split(".").slice(0, -1).some((_, i, parts) => namespaces.has(parts.slice(0, i + 1).join("."))))
    .sort();

export function deriveClientNamespaces() {
  const problems = new Set<string>();
  const unscoped: string[] = [];
  // What is drawn outside every scope: the root layout and the unknown address.
  const outside = new Set([path.join(APP, "layout.tsx"), path.join(APP, "not-found.tsx")]);
  const scopes = new Map<string, Set<string>>();
  for (const page of pages(APP)) {
    const dirs: string[] = [];
    for (let dir = path.dirname(page); dir !== APP; dir = path.dirname(dir)) dirs.unshift(dir);
    const at = dirs.findIndex((dir) => {
      const layout = path.join(dir, "layout.tsx");
      return existsSync(layout) && load(layout).scope !== null;
    });
    if (at < 0) {
      unscoped.push(path.relative(SRC, page));
      continue;
    }
    const scope = load(path.join(dirs[at]!, "layout.tsx")).scope!;
    dirs.slice(0, at).forEach((dir) => shellOf(dir).forEach((file) => outside.add(file)));
    const files = scopes.get(scope) ?? new Set<string>();
    scopes.set(scope, files);
    files.add(page);
    dirs.slice(at).forEach((dir) => shellOf(dir).forEach((file) => files.add(file)));
  }
  const base = clientNamespaces([...outside], problems);
  const namespaces: Record<string, string[]> = { base: minimal(base) };
  for (const [scope, files] of [...scopes].sort(([a], [b]) => a.localeCompare(b))) {
    // A nested provider replaces the messages above it, so each carries the base.
    namespaces[scope] = minimal(new Set([...base, ...clientNamespaces([...files], problems)]));
  }
  return { namespaces, unscoped, problems: [...problems].sort() };
}
