import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A select trigger shows its value, not what it chooses, and a file input shows
 * nothing: each needs a name of its own. The browser gate only sees what is on
 * a page when it loads, so dialogs and drawers are checked here.
 */
const src = path.join(__dirname, "..");
const files = globSync("**/*.tsx", { cwd: src }).filter((file) => !file.includes(".test.") && file !== path.join("components", "ui", "select.tsx"));

/** The opening tags of `name`, braces and arrows included. */
function openingTags(source: string, name: string) {
  return [...source.matchAll(new RegExp(`<${name}\\b`, "g"))].map((match) => {
    let end = match.index + match[0].length;
    let depth = 0;
    while (end < source.length && !(source[end] === ">" && depth === 0 && source[end - 1] !== "=")) {
      depth += source[end] === "{" ? 1 : source[end] === "}" ? -1 : 0;
      end += 1;
    }
    return { start: match.index, line: source.slice(0, match.index).split("\n").length, tag: source.slice(match.index, end) };
  });
}

/**
 * Named by itself, by the label around it, or by a label that points at its id.
 * An id passed in as a prop is named by whoever passes it. A control taken out
 * of the accessibility tree (a file input behind its button) needs no name.
 */
function named(tag: string, source: string, before: string) {
  if (/aria-label(ledby)?=|aria-hidden|\shidden\b|\{\.\.\./.test(tag)) return true;
  if (before.lastIndexOf("<label") > before.lastIndexOf("</label>")) return true;
  if (/\bid=\{[\w.]+\}/.test(tag)) return true;
  // A built id needs a label built the same way.
  const built = /\bid=(\{`[^`]*`\})/.exec(tag)?.[1];
  if (built) return source.includes(`htmlFor=${built}`);
  const id = /\bid="([^"]*)"/.exec(tag)?.[1];
  return Boolean(id && new RegExp(`htmlFor=(?:"${id}"|\\{[^}]*"${id}"[^}]*\\})`).test(source));
}

function unnamed(element: string, matches: (tag: string) => boolean = () => true) {
  return files.flatMap((file) => {
    const source = readFileSync(path.join(src, file), "utf8");
    return openingTags(source, element)
      .filter(({ tag, start }) => matches(tag) && !named(tag, source, source.slice(0, start)))
      .map(({ line }) => `${file}:${line}`);
  });
}

describe("control names", () => {
  it("names every select trigger", () => {
    expect(unnamed("SelectTrigger")).toEqual([]);
  });

  it("names every file input", () => {
    expect([...unnamed("input", (tag) => /type="file"/.test(tag)), ...unnamed("Input", (tag) => /type="file"/.test(tag))]).toEqual([]);
  });
});
