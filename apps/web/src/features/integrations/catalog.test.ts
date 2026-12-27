/**
 * Conformance: a new integration cannot ship with part of its manifest missing.
 * Types already force a provider per key; this checks what types cannot.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import { teamDigestLabel } from "@harly/emails";

import { SETTINGS_ENTRIES } from "@/features/settings/settings-index";
import { PERMISSIONS } from "@/features/workspaces/permissions";
import { INTEGRATIONS } from "@/features/workspaces/integrations-registry";
import { locales } from "@/i18n/config";
import { catalogFor } from "@/i18n/catalogs";
import { translatorFor } from "@/i18n/translator";

import { INTEGRATION_CATALOG, UNTRACKED_SLUGS } from "./catalog";
import { INTEGRATION_HEALTH_KEYS } from "./health/model";
import { INTEGRATION_PROVIDERS } from "./providers";

vi.mock("server-only", () => ({}));

const src = path.resolve(__dirname, "../..");
const actionsDir = path.join(src, "features/workspaces");

/** Settings actions that configure no outside connection. */
const NOT_INTEGRATIONS = new Set([
  "blind-feedback-settings-actions.ts",
  "gravatar-settings-actions.ts",
  "legal-settings-actions.ts",
  "portal-settings-actions.ts",
  "resume-photo-settings-actions.ts",
  "signature-settings-actions.ts",
]);

/** The exported connect and disconnect actions of a file that record nothing. */
function unrecorded(file: string): string[] {
  const source = readFileSync(path.join(actionsDir, file), "utf8");
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  return tree.statements.flatMap((node) => {
    if (!ts.isFunctionDeclaration(node) || !node.name) return [];
    const name = node.name.text;
    if (!/^(save.*(Settings|Credentials)Action|disconnect|disable|uninstall)/.test(name)) return [];
    if (/^saveAi(AutoScore|DuplicateCheck|ResumeAnonymization)/.test(name)) return [];
    return /auditIntegration\(|resourceType: "integration"/.test(node.getText(tree)) ? [] : [name];
  });
}

describe("integration manifests", () => {
  it("claims every marketplace entry exactly once, or says why not", () => {
    const claimed = INTEGRATION_CATALOG.flatMap((entry) => [...entry.slugs] as string[]);
    expect(new Set(claimed).size).toBe(claimed.length);
    const missing = INTEGRATIONS.map((item) => item.slug).filter(
      (slug) => !claimed.includes(slug) && !UNTRACKED_SLUGS[slug],
    );
    expect(missing, "Add a manifest in features/integrations/catalog.ts for these").toEqual([]);
  });

  it("claims every settings actions file that connects something", () => {
    const claimed = new Set<string>(INTEGRATION_CATALOG.map((entry) => entry.settingsActions));
    const files = readdirSync(actionsDir).filter((file) => file.endsWith("-settings-actions.ts"));
    expect(files.filter((file) => !claimed.has(file) && !NOT_INTEGRATIONS.has(file))).toEqual([]);
    for (const file of claimed) expect(files, file).toContain(file);
  });

  it("records connecting, changing and disconnecting in the audit log", () => {
    expect(INTEGRATION_CATALOG.flatMap((entry) => unrecorded(entry.settingsActions))).toEqual([]);
  });

  it.each(INTEGRATION_CATALOG.map((entry) => [entry.key, entry] as const))("%s is complete", (key, entry) => {
    expect(INTEGRATION_HEALTH_KEYS).toContain(key);
    expect(INTEGRATION_PROVIDERS[key]?.describe).toBeTypeOf("function");
    expect(INTEGRATION_PROVIDERS[key]?.probe).toBeTypeOf("function");
    expect(entry.name).not.toBe("");
    expect(entry.permissions.length).toBeGreaterThan(0);
    for (const permission of entry.permissions) expect(PERMISSIONS).toContain(permission);
    for (const locale of locales) {
      const names = (catalogFor(locale) as unknown as { features: { integrationsHub: { names: Record<string, string> } } })
        .features.integrationsHub.names;
      expect(names[key], `${locale}: features.integrationsHub.names.${key}`).toBeTruthy();
    }
    for (const slug of entry.slugs) {
      expect(SETTINGS_ENTRIES.some((item) => item.id === `integrations.${slug}`), slug).toBe(true);
    }
    const [route] = entry.configureHref.split("#") as [string];
    const page = route.startsWith("/settings/integrations/")
      ? "app/(dashboard)/settings/integrations/[slug]/page.tsx"
      : `app/(dashboard)${route}/page.tsx`;
    expect(existsSync(path.join(src, page)), page).toBe(true);
  });

  it.each(locales)("names the integration in the %s notice", (locale) => {
    for (const notice of ["integrationNeedsReconnect", "integrationFailing"]) {
      const t = translatorFor(locale, `labels.notifications.${notice}`);
      const titles = INTEGRATION_CATALOG.map(({ key, name }) => t("title", { integration: key, name }));
      expect(new Set(titles).size).toBe(INTEGRATION_CATALOG.length);
      expect(titles.filter((title) => title.includes("{"))).toEqual([]);
    }
  });

  it("words the notice in the digest", () => {
    expect(teamDigestLabel("integration.needs_reconnect")).not.toBe("update");
  });
});
