import { describe, expect, it } from "vitest";

import messages from "../../../messages/en.json";
import { SETTINGS_ENTRIES, searchSettings, visibleSettings, type SettingsEntry } from "./settings-index";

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
    const viewer = { canOpen: (section: string) => section !== "/settings/email", isOwner: false, isDemo: true };
    expect(visibleSettings(entries, viewer)).toEqual([]);
    expect(visibleSettings(entries, { canOpen: () => true, isOwner: true, isDemo: false })).toHaveLength(3);
  });
});
