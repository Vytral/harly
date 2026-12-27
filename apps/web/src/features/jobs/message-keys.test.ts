import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import en from "../../../messages/en.json";

/**
 * Every static `t("key")` call in the job editor and lifecycle screens must
 * exist in the English catalog. A missing key renders as its raw path in
 * production, and the lifecycle dialogs cannot be rendered on the server to
 * catch it, so the calls are checked against the catalog directly.
 */
const FILES = [
  ...readdirSync(__dirname)
    .filter((name) => name.endsWith(".tsx") && !name.endsWith(".test.tsx"))
    .map((name) => join(__dirname, name)),
  ...readdirSync(join(__dirname, "sections"))
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => join(__dirname, "sections", name)),
  resolve(__dirname, "../candidates/AddCandidateDrawer.tsx"),
  resolve(__dirname, "../applications/ApplyForm.tsx"),
];

function lookup(path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined),
      en,
    );
}

describe("message keys used by job screens exist in the English catalog", () => {
  it.each(FILES.map((file) => [file.slice(file.indexOf("src/") + 4), file]))("%s", (_name, file) => {
    const source = readFileSync(file as string, "utf8");
    const namespaces = new Map<string, string>();
    for (const match of source.matchAll(/const\s+(\w+)\s*=\s*useTranslations\(\s*"([^"]+)"\s*\)/g)) {
      namespaces.set(match[1]!, match[2]!);
    }

    const missing: string[] = [];
    for (const [variable, namespace] of namespaces) {
      const call = new RegExp(`\\b${variable}(?:\\.rich|\\.has)?\\(\\s*"([^"$]+)"`, "g");
      for (const match of source.matchAll(call)) {
        const key = `${namespace}.${match[1]}`;
        if (lookup(key) === undefined) missing.push(key);
      }
    }
    expect(missing).toEqual([]);
  });
});
