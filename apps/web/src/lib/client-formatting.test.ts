import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { clientModules } from "@/i18n/derive-client-namespaces";

/**
 * What the browser formats while drawing must come out as the server drew it.
 * A date without a zone takes the machine's, and a format without a language
 * takes the machine's too: the server's in one place, the reader's in the other,
 * and React throws the page's markup away (error #418).
 */
function unstated(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = node.expression;
      const format = /^Intl\.(DateTimeFormat|NumberFormat|RelativeTimeFormat|ListFormat)$/.exec(callee.getText());
      const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      const receiver = ts.isPropertyAccessExpression(callee) ? callee.expression.getText() : "";
      const ofDate =
        /^toLocale(Date|Time)String$/.test(method) ||
        (method === "toLocaleString" && /new Date\(|At!?$|Date!?$|^date$/.test(receiver));
      // Asking which zone the browser is in formats nothing.
      const asking = node.parent.getText().includes("resolvedOptions");
      // The year on the machine's calendar is another year for half a day each New Year.
      if (/^new Date\(\)\.getFullYear$/.test(callee.getText()) && /\.tsx$/.test(file)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${path.relative(process.cwd(), file)}:${line + 1} ${node.getText()}`);
      }
      if ((format && !asking) || ofDate || method === "toLocaleString") {
        const [locale, options] = node.arguments ?? [];
        const dated = ofDate || format?.[1] === "DateTimeFormat";
        if (!locale || locale.getText() === "undefined" || (dated && !/\btimeZone\b/.test(options?.getText() ?? ""))) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart());
          found.push(`${path.relative(process.cwd(), file)}:${line + 1} ${node.getText().replace(/\s+/g, " ").slice(0, 80)}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("formatting in the browser", () => {
  it("states the language and, for a date, the time zone (useViewerTimeZone)", () => {
    expect(clientModules().flatMap((file) => unstated(file, readFileSync(file, "utf8")))).toEqual([]);
  }, 30_000);

  it("sees what states neither", () => {
    const bad = `a.toLocaleString(); new Intl.NumberFormat(); new Intl.DateTimeFormat(locale, { dateStyle: "short" }); new Date(x).toLocaleDateString(locale); new Date().getFullYear();`;
    expect(unstated("example.tsx", bad)).toHaveLength(5);
    const good = `count.toLocaleString(locale); new Intl.DateTimeFormat(locale, { timeZone }); Intl.DateTimeFormat().resolvedOptions().timeZone; new Date().getUTCFullYear();`;
    expect(unstated("example.tsx", good)).toEqual([]);
  });
});
