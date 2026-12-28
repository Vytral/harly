import { describe, expect, it } from "vitest";

import messages from "../../../messages/en.json";
import spanish from "../../../messages/es.json";
import { BUILTIN_ROLE_PERMISSIONS } from "@/features/workspaces/permissions";
import {
  SETTINGS_ENTRIES,
  searchSettings,
  settingsViewer,
  visibleSettings,
  type SettingsEntry,
} from "./settings-index";

const entry = (id: string, section: string, extra: Partial<SettingsEntry> = {}): SettingsEntry => ({
  id,
  href: "/settings" as never,
  titleKey: `${id}.title`,
  keywordsKey: `${id}.keywords`,
  section,
  ...extra,
});
const entries = [
  entry("sender", "/settings/email"),
  entry("timezone", "/settings", { ownerOnly: true }),
  entry("calendar", "/settings/integrations", { hiddenInDemo: true }),
];
const words: Record<string, string> = {
  "sender.title": "Remitente",
  "sender.keywords": "correo, zona horaria",
  "timezone.title": "Zona horaria",
  "timezone.keywords": "huso",
  "calendar.title": "Calendario",
  "calendar.keywords": "google, reunión",
};
const t = (key: string) => words[key]!;

describe("settings index", () => {
  it("has a title and keywords in the catalog for every entry", () => {
    const catalog = messages.shell.settingsSearch;
    const text = (key: string) =>
      key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], catalog);
    expect(SETTINGS_ENTRIES.length).toBeGreaterThan(0);
    expect(new Set(SETTINGS_ENTRIES.map((e) => e.id)).size).toBe(SETTINGS_ENTRIES.length);
    for (const registered of SETTINGS_ENTRIES) {
      expect(text(registered.titleKey), registered.id).toEqual(expect.any(String));
      expect(text(registered.keywordsKey), registered.id).toEqual(expect.any(String));
    }
  });

  it("matches every word in titles and synonyms, ignoring case and accents, titles first", () => {
    expect(searchSettings("ZONA horaria", entries, t).map((e) => e.id)).toEqual(["timezone", "sender"]);
    expect(searchSettings("reunion", entries, t).map((e) => e.id)).toEqual(["calendar"]);
    expect(searchSettings("zona google", entries, t)).toEqual([]);
    expect(searchSettings("  ", entries, t)).toEqual([]);
  });

  it("filters by section permission, ownership and demo mode", () => {
    const viewer = {
      canOpen: (section: string) => section !== "/settings/email",
      can: () => true,
      isOwner: false,
      isDemo: true,
    };
    expect(visibleSettings(entries, viewer)).toEqual([]);
    expect(visibleSettings(entries, { ...viewer, canOpen: () => true, isOwner: true, isDemo: false })).toHaveLength(3);
  });
});

const lookup = (catalog: typeof messages) => (key: string) =>
  key
    .split(".")
    .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], catalog.shell.settingsSearch) as string;
const found = (query: string, catalog = messages) =>
  searchSettings(query, SETTINGS_ENTRIES, lookup(catalog)).map((item) => item.id);

describe("the real settings index", () => {
  it.each(["calendar", "slack", "notifications", "timezone", "smtp", "2fa"])("answers %s", (query) => {
    expect(found(query)).not.toEqual([]);
  });

  it("answers what a Spanish speaker types, with or without accents", () => {
    expect(found("mensajeria", spanish)[0]).toBe("integrations.slack");
    expect(found("Mensajería", spanish)[0]).toBe("integrations.slack");
    expect(found("horaria zona", spanish)[0]).toBe("company.timezone");
  });

  it("puts an exact title first", () => {
    expect(found("webhooks")[0]).toBe("developers.webhooks");
    expect(found("api keys")[0]).toBe("developers.apiKeys");
    expect(found("roles")[0]).toBe("members.roles");
  });

  it("matches short words only where a word starts", () => {
    expect(found("ai")).toContain("ai.provider");
    expect(found("ai")).not.toContain("email.delivery");
  });

  const ids = (permissions: Parameters<typeof settingsViewer>[0], isOwner = false, isDemo = false) =>
    visibleSettings(SETTINGS_ENTRIES, settingsViewer(permissions, { isOwner, isDemo })).map((item) => item.id);

  it("lists nothing a person may not open", () => {
    expect(ids([])).toEqual([]);
    expect(ids(["dsar:manage"])).toEqual(["legal.dsar"]);
    expect(ids(BUILTIN_ROLE_PERMISSIONS.admin).filter((id) => id.startsWith("updates."))).toEqual([]);
    expect(ids(["members:read"])).toEqual(["members.list"]);
    expect(ids(["mcp:use"])).toEqual(["agents.connect", "agents.apps"]);
    // The hiring page admits them for this one card.
    expect(ids(["interviews:manage"])).toEqual(["hiring.interviewTypes"]);
    expect(ids(["templates:manage"])).toEqual(["hiring.templates"]);
    expect(ids(["settings:edit"])).not.toContain("hiring.interviewTypes");
    expect(ids(["mcp:manage"], false, true)).toEqual([]);
    expect(ids(["settings:edit"]).some((id) => id.startsWith("integrations."))).toBe(false);
  });
});
