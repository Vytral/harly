import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { WEBHOOK_EVENTS } from "@/server/webhooks/events";

import { kindForType, NOTIFICATION_KINDS } from "./kinds";

const SOURCE = path.resolve(__dirname, "../..");

/** Functions whose argument names a `notifications.type`. */
const PRODUCERS = new Set(["createNotification", "notifyOfferFollowers"]);

/**
 * Places that pass a type through from their caller, so it is not written there.
 * Their values are covered by the named source.
 */
const FORWARDED: Record<string, string> = {
  "server/notify/inbox.ts: event": "WEBHOOK_EVENTS",
  "server/notify/inbox.ts: rows without a type": "createNotification spreads its caller's type",
  "features/offers/notify.ts: input.type": "callers of notifyOfferFollowers",
  "features/comms/notify.ts: type": "NotifyInput; notify() refuses an unregistered type",
};

type Found = { file: string; value: string; dynamic: boolean };

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "test-support" ? [] : sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/** The values a `type:` initializer can take: literals, or a template's head. */
function literals(node: ts.Expression): string[] | null {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node)) return [`${node.head.text}*`];
  if (ts.isConditionalExpression(node)) {
    const left = literals(node.whenTrue);
    const right = literals(node.whenFalse);
    return left && right ? [...left, ...right] : null;
  }
  return null;
}

function typesIn(node: ts.Node, out: ts.Expression[]) {
  if (ts.isPropertyAssignment(node) && node.name.getText() === "type") {
    out.push(node.initializer);
    return;
  }
  if (ts.isShorthandPropertyAssignment(node) && node.name.text === "type") out.push(node.name);
  ts.forEachChild(node, (child) => typesIn(child, out));
}

function notificationWrite(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return PRODUCERS.has(callee.text);
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "values") return false;
  return /\.insert\(\s*notifications\s*\)$/.test(callee.expression.getText());
}

function scan(): Found[] {
  return sourceFiles(SOURCE).flatMap((full) => {
    const text = readFileSync(full, "utf8");
    if (!/createNotification|notifyOfferFollowers|insert\(\s*notifications\s*\)/.test(text)) return [];
    const file = path.relative(SOURCE, full);
    const source = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true);
    const found: Found[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && notificationWrite(node)) {
        const argument = node.arguments[0]!;
        const expressions: ts.Expression[] = [];
        typesIn(argument, expressions);
        if (expressions.length === 0) {
          found.push({ file, value: "rows without a type", dynamic: true });
        }
        for (const expression of expressions) {
          const values = literals(expression);
          if (values) found.push(...values.map((value) => ({ file, value, dynamic: false })));
          else found.push({ file, value: expression.getText(), dynamic: true });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  });
}

const all = Object.values(NOTIFICATION_KINDS).flatMap((kind) => [...kind.types, ...kind.planned]);
const written = Object.values(NOTIFICATION_KINDS).flatMap((kind) => [...kind.types]);

describe("notification kind registry", () => {
  const found = scan();

  it("registers every type the code writes", () => {
    const literal = found.filter((item) => !item.dynamic);
    expect(literal.length).toBeGreaterThan(25);
    const missing = literal.filter(({ value }) =>
      value.endsWith("*")
        ? !written.some((type) => type.startsWith(value.slice(0, -1)))
        : !written.includes(value),
    );
    expect(missing).toEqual([]);
  });

  it("knows every place that writes a type it does not spell out", () => {
    const dynamic = found.filter((item) => item.dynamic).map((item) => `${item.file}: ${item.value}`);
    expect([...new Set(dynamic)].sort()).toEqual(Object.keys(FORWARDED).sort());
  });

  it("registers every domain event the in-app bridge forwards", () => {
    expect(WEBHOOK_EVENTS.filter((event) => kindForType(event) === null)).toEqual([]);
  });

  it("puts each type in one kind", () => {
    expect(all.filter((type, index) => all.indexOf(type) !== index)).toEqual([]);
  });

  it("only offers a default email mode the kind supports, or off", () => {
    for (const kind of Object.values(NOTIFICATION_KINDS)) {
      expect([...kind.emailModes, "off"]).toContain(kind.defaultEmail);
    }
  });
});
