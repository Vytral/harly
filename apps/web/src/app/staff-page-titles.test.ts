import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const app = __dirname;
const locales = ["en", "es", "de", "fr", "nl-NL", "pt-BR"];

const pages = ["(dashboard)", "(fullscreen)"].flatMap((group) =>
  (readdirSync(path.join(app, group), { recursive: true }) as string[])
    .filter((file) => file.endsWith("page.tsx"))
    .map((file) => path.join(group, file)),
);

/** Pages that only send the visitor elsewhere never show a title of their own. */
const isForwarder = (source: string) => /\b(redirect|notFound)\(/.test(source) && !source.includes("return");

describe("staff page titles", () => {
  it("gives every dashboard, settings and editor page a title", () => {
    const untitled = pages.filter((page) => {
      const source = readFileSync(path.join(app, page), "utf8");
      return !isForwarder(source) && !/export (async function|function|const) (generateM|m)etadata/.test(source);
    });
    expect(untitled).toEqual([]);
  });

  it("takes each title from a message that exists in every language", () => {
    const keys = new Set(
      [...pages, "(dashboard)/not-found.tsx"].flatMap((page) =>
        [...readFileSync(path.join(app, page), "utf8").matchAll(/"((?:pages|shell)\.[\w.]+)"(?=[,)])/g)]
          .map((match) => match[1]!)
          .filter((key) => /titles\.|shell\.(nav|settingsNav)\.|page\.title$/.test(key)),
      ),
    );
    expect(keys.size).toBeGreaterThan(30);
    for (const locale of locales) {
      const messages = JSON.parse(readFileSync(path.join(app, `../../messages/${locale}.json`), "utf8"));
      const missing = [...keys].filter(
        (key) => typeof key.split(".").reduce((node, part) => node?.[part], messages) !== "string",
      );
      expect(missing, locale).toEqual([]);
    }
  });
});
