/**
 * Keeps settings search complete: every settings card has an id and an entry,
 * every entry points at something real and reads well in all six languages.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { catalogFor } from "@/i18n/catalogs";
import { locales } from "@/i18n/config";
import { PERMISSIONS, SETTINGS_SECTION_PERMISSION } from "@/features/workspaces/permissions";
import { SETTINGS_ENTRIES, SETTINGS_LINKS, SETTINGS_SECTION_LABELS } from "./settings-index";

const src = path.resolve(__dirname, "../..");
const settingsApp = path.join(src, "app/(dashboard)/settings");

/** Cards that are part of another entry, or not a setting. Counted, so a new one still fails. */
const UNINDEXED_CARDS: Record<string, { count: number; why: string }> = {
  "features/workspaces/SignatureSettingsCard.tsx": { count: 1, why: "saved signatures, only there once switched on" },
  "features/workspaces/MembersSection.tsx": { count: 1, why: "pending invitations, only there when some are" },
  "features/documents/HoldsAwaitingRetentionCard.tsx": { count: 1, why: "released holds to review, only there when some are" },
  "features/documents/RemovedDocumentHoldsCard.tsx": { count: 1, why: "a record, not a setting; only there when some documents are gone" },
  "features/workspaces/CandidatePortalCard.tsx": { count: 1, why: "one card per OAuth provider, under #portal-oauth" },
  "features/workspaces/RolesManager.tsx": { count: 1, why: "one card per role, under #roles" },
  "features/ai-usage/UsageReport.tsx": { count: 6, why: "a report, not settings; reached through ai.usage" },
};

/** Read, not imported: the registry pulls in the whole server. */
function registry() {
  const file = path.join(src, "features/workspaces/integrations-registry.ts");
  const tree = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const slugs: string[] = [];
  let categories: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
      const { elements } = node.initializer;
      if (node.name.getText(tree) === "CATEGORY_ORDER") {
        categories = elements.map((element) => (element as ts.StringLiteral).text);
      }
      if (node.name.getText(tree) === "INTEGRATIONS") {
        for (const element of elements as ts.NodeArray<ts.ObjectLiteralExpression>) {
          const fields = new Map(
            element.properties.map((property) => [
              property.name!.getText(tree),
              (property as ts.PropertyAssignment).initializer,
            ]),
          );
          // Coming soon has no page to set up, and external ones live elsewhere.
          if (fields.has("comingSoon") || fields.has("externalHref")) continue;
          slugs.push((fields.get("slug") as ts.StringLiteral).text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { slugs, categories };
}

const relative = (file: string) => path.relative(src, file).split(path.sep).join("/");

function sourceFile(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? path.join(src, specifier.slice(2))
    : specifier.startsWith(".")
      ? path.resolve(path.dirname(from), specifier)
      : null;
  if (!base) return null;
  return [`${base}.tsx`, `${base}.ts`].find((file) => existsSync(file)) ?? null;
}

type Scan = { ids: Set<string>; cardIds: string[]; unanchored: number; imports: string[] };

const { slugs, categories } = registry();

/** Anchors built from data: the integration categories and the importers. */
const BUILT_ANCHORS: Record<string, string[]> = {
  "app/(dashboard)/settings/integrations/page.tsx": [
    ...categories.map((category) => `integrations-${category}`),
    "integrations-import",
  ],
};

const scans = new Map<string, Scan>();

function scan(file: string): Scan {
  const cached = scans.get(file);
  if (cached) return cached;
  const result: Scan = { ids: new Set(), cardIds: [], unanchored: 0, imports: [] };
  const tree = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
      const specifier = (node.moduleSpecifier as ts.StringLiteral).text;
      // Settings live in features; the shared kit has no settings of its own.
      if (specifier.startsWith("@/features/") || specifier.startsWith(".")) {
        const target = sourceFile(file, specifier);
        if (target) result.imports.push(target);
      }
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(tree);
      const attribute = node.attributes.properties.find(
        (property) => ts.isJsxAttribute(property) && property.name.getText(tree) === "id",
      ) as ts.JsxAttribute | undefined;
      const id = attribute?.initializer && ts.isStringLiteral(attribute.initializer)
        ? attribute.initializer.text
        : null;
      if (id) result.ids.add(id);
      if (tag === "Card" || tag === "FormSection") {
        if (id) result.cardIds.push(id);
        else result.unanchored += 1;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  scans.set(file, result);
  return result;
}

/** Every source file a page draws from. */
function reachable(page: string): string[] {
  const seen = new Set<string>();
  const queue = [page];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    queue.push(...scan(file).imports);
  }
  return [...seen];
}

/** Settings pages by route. Integration detail pages are indexed by name below. */
const pages = new Map(
  readdirSync(settingsApp, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith("page.tsx") && !file.includes("["))
    .map((file) => {
      const route = path.dirname(file).split(path.sep).join("/");
      return [route === "." ? "/settings" : `/settings/${route}`, path.join(settingsApp, file)];
    }),
);

const sectionOf = (route: string) =>
  Object.keys(SETTINGS_SECTION_PERMISSION)
    .concat("/settings/updates")
    .filter((section) => route === section || (section !== "/settings" && route.startsWith(`${section}/`)))
    .at(-1) ?? "/settings";

const howToAdd = (section: string, anchor: string) => `

To add it:
  1. apps/web/src/features/settings/settings-index.ts, in SETTINGS_ENTRIES:
       card("${section}", "${anchor}", "<area>.<name>"),
     (add { permission: "..." } if the card needs more than its page does)
  2. apps/web/messages/{en,es,de,fr,nl-NL,pt-BR}.json, under shell.settingsSearch.items.<area>.<name>:
       "title": the card's title, "keywords": "at least, two, synonyms people type"
`;

describe("settings search covers settings", () => {
  it("indexes every card", () => {
    const anchors = new Set(SETTINGS_ENTRIES.map((entry) => entry.href));
    const problems: string[] = [];
    const unanchored = new Map<string, number>();
    for (const [route, page] of pages) {
      const section = sectionOf(route);
      for (const file of reachable(page)) {
        const { cardIds, unanchored: count } = scan(file);
        if (count) unanchored.set(relative(file), count);
        // A sub-page's forms are reached through the card on the section page.
        if (route !== section) continue;
        for (const id of cardIds) {
          if (!anchors.has(`${section}#${id}` as never)) {
            problems.push(`${relative(file)}: the card id="${id}" on ${section} has no settings search entry.${howToAdd(section, id)}`);
          }
        }
      }
    }
    for (const [file, count] of unanchored) {
      const allowed = UNINDEXED_CARDS[file]?.count ?? 0;
      if (count > allowed) {
        problems.push(
          `${file}: ${count - allowed} <Card> or <FormSection> without a literal id, so settings search cannot reach it. Give it id="my-card".${howToAdd("/settings/<section>", "my-card")}If it is not a setting of its own, count it in UNINDEXED_CARDS in this test, with the reason.`,
        );
      }
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("has no entry pointing at nothing", () => {
    expect(slugs).toContain("slack");
    const problems = SETTINGS_ENTRIES.flatMap((entry) => {
      const [route, anchor] = entry.href.split("#") as [string, string?];
      if (route !== entry.section && !route.startsWith(`${entry.section}/`)) return [`${entry.id}: ${entry.href} is outside ${entry.section}`];
      // Pages outside settings, which the menu links to.
      if (SETTINGS_LINKS.includes(route)) return [];
      if (anchor === undefined) {
        const slug = route.replace("/settings/integrations/", "");
        return slugs.includes(slug) ? [] : [`${entry.id}: no integration page "${slug}"`];
      }
      const page = pages.get(route);
      if (!page) return [`${entry.id}: there is no page at ${route}`];
      const found = reachable(page).some(
        (file) => scan(file).ids.has(anchor) || BUILT_ANCHORS[relative(file)]?.includes(anchor),
      );
      return found ? [] : [`${entry.id}: nothing on ${route} has id="${anchor}"`];
    });
    expect(problems, problems.join("\n")).toEqual([]);

    const missing = slugs.filter((slug) => !SETTINGS_ENTRIES.some((entry) => entry.href === `/settings/integrations/${slug}`));
    expect(missing, `Add integration("<slug>") to SETTINGS_ENTRIES, and its title and keywords, for: ${missing.join(", ")}`).toEqual([]);
  });

  it("has a unique id, a section with a name and a known permission", () => {
    expect(new Set(SETTINGS_ENTRIES.map((entry) => entry.id)).size).toBe(SETTINGS_ENTRIES.length);
    for (const entry of SETTINGS_ENTRIES) {
      expect(SETTINGS_SECTION_LABELS[entry.section], entry.id).toBeTruthy();
      // Updates is owner only and has no grantable permission.
      expect(Boolean(SETTINGS_SECTION_PERMISSION[entry.section]) || entry.ownerOnly, entry.id).toBe(true);
      if (entry.permission) expect(PERMISSIONS, entry.id).toContain(entry.permission);
    }
  });

  it.each(locales.map((locale) => [locale, catalogFor(locale)] as const))("has a title and two synonyms for every entry in %s", (locale, catalog) => {
    const read = (key: string) =>
      key.split(".").reduce<unknown>(
        (node, part) => (node as Record<string, unknown> | undefined)?.[part],
        catalog.shell.settingsSearch,
      );
    const problems = SETTINGS_ENTRIES.flatMap((entry) => {
      const title = read(entry.titleKey);
      const keywords = read(entry.keywordsKey);
      const words = typeof keywords === "string" ? keywords.split(",").filter((word) => word.trim()) : [];
      return typeof title === "string" && title.trim() && words.length >= 2
        ? []
        : [`messages/${locale}.json needs shell.settingsSearch.${entry.titleKey} and at least two comma-separated synonyms in ${entry.keywordsKey}`];
    });
    expect(problems, problems.join("\n")).toEqual([]);
  });
});
