/**
 * The one index of settings, read by the settings search and the command menu.
 * Each settings card adds its entry here when it gains an anchor.
 */
import type { Route } from "next";

import type { SETTINGS_SECTION_PERMISSION } from "@/features/workspaces/permissions";

export type SettingsEntry = {
  /** "company.timezone". */
  id: string;
  /** "/settings#timezone". */
  href: Route;
  /** Under `shell.settingsSearch`: `items.<id>.title`. */
  titleKey: string;
  /** Comma-separated, localised synonyms in the same namespace. */
  keywordsKey: string;
  section: keyof typeof SETTINGS_SECTION_PERMISSION;
  ownerOnly?: boolean;
  hiddenInDemo?: boolean;
};

export type SettingsTranslator = (key: string) => string;

export const SETTINGS_ENTRIES: readonly SettingsEntry[] = [
  {
    id: "hiring.defaultInterviewHours",
    href: "/settings/hiring#scheduling-default-hours" as Route,
    titleKey: "items.hiring.defaultInterviewHours.title",
    keywordsKey: "items.hiring.defaultInterviewHours.keywords",
    section: "/settings/hiring",
  },
  {
    id: "email.candidateEmails",
    href: "/settings/email#candidate-emails" as Route,
    titleKey: "items.email.candidateEmails.title",
    keywordsKey: "items.email.candidateEmails.keywords",
    section: "/settings/email",
  },
];

/** The entries this viewer may open. `canOpen` answers for one section. */
export function visibleSettings(
  entries: readonly SettingsEntry[],
  viewer: { canOpen(section: string): boolean; isOwner: boolean; isDemo: boolean },
): SettingsEntry[] {
  return entries.filter(
    (entry) =>
      viewer.canOpen(entry.section) &&
      (!entry.ownerOnly || viewer.isOwner) &&
      (!entry.hiddenInDemo || !viewer.isDemo),
  );
}

function fold(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/** Every word must appear in the title or a keyword; title matches come first. */
export function searchSettings(
  query: string,
  entries: readonly SettingsEntry[],
  t: SettingsTranslator,
): SettingsEntry[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return entries
    .flatMap((entry) => {
      const title = fold(t(entry.titleKey));
      const text = `${title} ${fold(t(entry.keywordsKey))}`;
      if (!words.every((word) => text.includes(word))) return [];
      return [{ entry, inTitle: words.every((word) => title.includes(word)) }];
    })
    .sort((a, b) => Number(b.inTitle) - Number(a.inTitle))
    .map(({ entry }) => entry);
}
