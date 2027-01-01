import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * On Workers, work nobody waits for is lost with the request's database
 * connections. Server code that does not await a promise must hand it to
 * `keepAlive` from `@harly/db/background`.
 */
const root = join(__dirname, "..");

/**
 * Calls that need not be handed over, by how they start: awaited elsewhere,
 * synchronous, in the browser, or with nothing to lose.
 */
const allowed = [
  // Awaited by the code around them.
  "features/automations/runtime/operational-policy.ts: running.catch",
  "lib/calendar/accounts.ts: work.then",
  "server/webhooks/dispatch.ts: work.then",
  "lib/reader/run.ts: work.catch",
  // Watches the reader process, which Workers does not have.
  "lib/reader/run.ts: watch",
  "lib/resume/extract-photo.ts: work.catch",
  // A Set and a list, not promises.
  "features/candidates/retention-chats.ts: remove.add",
  "features/automations/explain/actions.ts: out.reasons.push",
  // Closes a document; no database.
  "server/api/contracts/core.ts: reader.cancel()",
  "lib/resume/photo-candidates.ts: pdf.loadingTask.destroy()",
  "lib/reader/tasks.ts: pdf.loadingTask.destroy()",
  // Browser code in files without "use client".
  "features/comms/move-email-toast.ts: ",
  "features/pipeline/board-write-queue.ts: ",
  "features/search/search-controller.ts: ",
  "lib/notification-island/toast.ts: ",
];

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec|d)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** Promises a file starts and leaves: `void f()`, or `f().catch()` on a line of its own. */
export function floating(path: string, text: string): string[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const first = file.statements[0];
  if (first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use client") {
    return [];
  }
  const asynchronous = new Set<string>();
  const found: string[] = [];
  const declared = (node: ts.Node) => {
    if (
      (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name && ts.isIdentifier(node.name)
    ) {
      const fn = ts.isVariableDeclaration(node) ? node.initializer : node;
      if (fn && ts.canHaveModifiers(fn) && ts.getModifiers(fn)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) {
        asynchronous.add(node.name.text);
      }
    }
    ts.forEachChild(node, declared);
  };
  const chained = (node: ts.Expression) =>
    ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
    ["then", "catch", "finally"].includes(node.expression.name.text);
  const report = (call: ts.CallExpression) => found.push(call.expression.getText().replace(/\s+/g, ""));
  const visit = (node: ts.Node) => {
    if (ts.isVoidExpression(node) && ts.isCallExpression(node.expression)) report(node.expression);
    else if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
      const call = node.expression;
      if (chained(call) || (ts.isIdentifier(call.expression) && asynchronous.has(call.expression.text))) report(call);
    }
    ts.forEachChild(node, visit);
  };
  declared(file);
  visit(file);
  return found;
}

describe("work left running in server code", () => {
  it("finds the shapes that lose work", () => {
    const text = `async function send() {}
      function a() { void send(); send(); send().catch(() => {}); }
      async function b() { await send(); await send().catch(() => {}); return send(); }
      function c() { keepAlive(send().catch(() => {})); }`;
    expect(floating("x.ts", text)).toEqual(["send", "send", "send().catch"]);
    expect(floating("x.ts", `"use client";\nvoid fetch("/a");`)).toEqual([]);
  });

  // Parses every server file, which a busy CI machine does not do in the default five seconds.
  it("hands every promise it does not await to keepAlive", { timeout: 60_000 }, () => {
    const found = ["app", "features", "lib", "server"].flatMap((directory) =>
      sources(join(root, directory)).flatMap((path) =>
        floating(path, readFileSync(path, "utf8")).map((call) => `${relative(root, path)}: ${call}`)));
    expect(found.filter((entry) => !allowed.some((start) => entry.startsWith(start)))).toEqual([]);
  });
});
