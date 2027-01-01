/**
 * The one index of settings, read by the settings search and the command menu.
 *
 * Adding a settings card: give it an `id`, add one line to `SETTINGS_ENTRIES`
 * here and `shell.settingsSearch.items.<id>.{title,keywords}` to all six
 * catalogs. `settings-index.guard.test.ts` fails until all three exist.
 */
import type { Route } from "next";

import { INTEGRATION_CATALOG } from "@/features/integrations/catalog";
import {
  SETTINGS_SECTION_PERMISSION,
  type Permission,
} from "@/features/workspaces/permissions";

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
  /** Needed on top of the section's, when the card itself is gated. */
  permission?: Permission;
  ownerOnly?: boolean;
  hiddenInDemo?: boolean;
};

export type SettingsTranslator = (key: string) => string;

/** Each section's name under `shell.settingsNav`. */
export const SETTINGS_SECTION_LABELS: Readonly<Record<string, string>> = {
  "/settings": "company",
  "/settings/members": "members",
  "/settings/hiring": "hiring",
  "/settings/portal": "portal",
  "/settings/email": "email",
  "/settings/email/log": "emailLog",
  "/settings/notifications": "notifications",
  "/dashboard/career-page": "careers",
  "/dashboard/templates": "templates",
  "/settings/signature": "signature",
  "/settings/ai": "ai",
  "/settings/integrations": "integrations",
  "/settings/ai-agents": "agents",
  "/settings/developers": "developers",
  "/settings/security": "security",
  "/settings/legal": "legal",
  "/settings/updates": "updates",
};

type Gate = Pick<SettingsEntry, "permission" | "ownerOnly" | "hiddenInDemo">;

/** `anchor` is the `id` of the card (or control) on the section's page. */
function card(section: string, anchor: string, id: string, gate: Gate = {}): SettingsEntry {
  return entry(section, `${section}#${anchor}`, id, gate);
}

function entry(section: string, href: string, id: string, gate: Gate = {}): SettingsEntry {
  return {
    id,
    href: href as Route,
    titleKey: `items.${id}.title`,
    keywordsKey: `items.${id}.keywords`,
    section,
    ...gate,
  };
}

/** Listed in the settings menu, but a page of their own outside it. */
export const SETTINGS_LINKS: readonly string[] = ["/dashboard/career-page", "/dashboard/templates"];

/** An integration has a page of its own. */
function integration(slug: string): SettingsEntry {
  const section = "/settings/integrations";
  return entry(section, `${section}/${slug}`, `integrations.${slug}`);
}

const editsSettings: Gate = { permission: "settings:edit" };
const agents: Gate = { hiddenInDemo: true };
const owner: Gate = { ownerOnly: true };

export const SETTINGS_ENTRIES: readonly SettingsEntry[] = [
  card("/settings", "company-identity", "company.identity"),
  card("/settings", "ws-timezone", "company.timezone"),
  card("/settings", "company-sidebar-logo", "company.sidebarLogo"),
  card("/settings", "company-brand", "company.brand"),
  card("/settings", "branding-hide-harly", "company.harlyBranding"),

  entry("/dashboard/career-page", "/dashboard/career-page", "company.careers"),

  card("/settings/members", "members", "members.list"),
  card("/settings/members", "member-invite", "members.invite", { permission: "members:invite" }),
  card("/settings/members", "member-invite", "members.inviteLink", { permission: "invite_links:manage" }),
  card("/settings/members", "roles", "members.roles", { permission: "roles:manage" }),

  card("/settings/hiring", "blind-feedback", "hiring.blindFeedback", editsSettings),
  card("/settings/hiring", "rejection-reasons", "hiring.rejectionReasons", editsSettings),
  card("/settings/hiring", "review-hold", "hiring.reviewHold", editsSettings),
  card("/settings/hiring", "job-alerts", "hiring.jobAlerts", editsSettings),
  card("/settings/hiring", "job-feed", "hiring.jobFeed", editsSettings),
  card("/settings/hiring", "gravatar", "hiring.gravatar", editsSettings),
  card("/settings/hiring", "resume-photo", "hiring.resumePhoto", editsSettings),
  card("/settings/hiring", "scheduling-default-hours", "hiring.defaultInterviewHours", editsSettings),
  card("/settings/hiring", "interview-types", "hiring.interviewTypes", { permission: "interviews:manage" }),
  card("/settings/hiring", "accommodation-contact", "hiring.accommodationContact", editsSettings),
  entry("/dashboard/templates", "/dashboard/templates", "hiring.templates"),

  card("/settings/portal", "candidate-portal", "portal.enable"),
  card("/settings/portal", "portal-sign-in", "portal.signIn"),
  card("/settings/portal", "portal-oauth", "portal.oauth"),
  card("/settings/portal", "portal-show-status", "portal.showStatus"),
  card("/settings/portal", "portal-show-team", "portal.showTeam"),
  card("/settings/portal", "portal-messages", "portal.messages"),
  card("/settings/portal", "portal-response-days", "portal.responseTime"),

  card("/settings/email", "email-delivery", "email.delivery"),
  card("/settings/email", "candidate-emails", "email.candidateEmails"),
  card("/settings/notifications", "team-notifications", "email.teamNotifications"),
  card("/settings/email", "email-replies", "email.replies"),
  card("/settings/email/log", "email-log", "email.log"),
  card("/settings/email/log", "email-suppressions", "email.suppressions"),

  card("/settings/signature", "signature", "signature.settings"),
  card("/settings/signature", "signature-otp", "signature.otp"),
  card("/settings/signature", "signature-expiration", "signature.expiration"),
  card("/settings/signature", "signature-reminder-cadence", "signature.reminders"),

  card("/settings/ai", "ai-model-provider", "ai.provider"),
  card("/settings/ai", "ai-features", "ai.features"),
  card("/settings/ai", "ai-auto-score", "ai.autoScore"),
  card("/settings/ai", "ai-duplicates", "ai.duplicates"),
  card("/settings/ai", "ai-resume-anonymization", "ai.anonymization"),
  card("/settings/ai", "ai-providers", "ai.providers"),
  card("/settings/ai", "ai-usage", "ai.usage"),
  entry("/settings/ai", "/settings/ai/usage#ai-monthly-limit", "ai.monthlyLimit"),
  entry("/settings/ai", "/settings/ai/usage#ai-parallel-requests", "ai.parallelRequests"),
  entry("/settings/ai", "/settings/ai/usage#ai-test-model", "ai.testModel"),
  card("/settings/ai", "assistant-branding", "ai.assistant"),

  // Each service ahead of its category, so a tie favours the one by name.
  // One entry per marketplace page of every manifest, plus the built-in signer.
  ...INTEGRATION_CATALOG.flatMap((manifest) => manifest.slugs.map(integration)),
  integration("harly-sign"),
  card("/settings/integrations", "integrations-status", "integrations.status"),
  card("/settings/integrations", "integrations", "integrations.catalog"),
  card("/settings/integrations", "integrations-calendar", "integrations.calendar"),
  card("/settings/integrations", "integrations-communication", "integrations.communication"),
  card("/settings/integrations", "integrations-signing", "integrations.signing"),
  card("/settings/integrations", "integrations-security", "integrations.security"),
  card("/settings/integrations", "integrations-automation", "integrations.automation"),
  card("/settings/integrations", "integrations-import", "integrations.import"),

  card("/settings/ai-agents", "ai-agents", "agents.connect", agents),
  card("/settings/ai-agents", "ai-agents-apps", "agents.apps", agents),
  card("/settings/ai-agents", "ai-agents-controls", "agents.controls", { ...agents, permission: "mcp:manage" }),

  card("/settings/developers", "api-keys", "developers.apiKeys"),
  card("/settings/developers", "webhooks", "developers.webhooks"),
  card("/settings/developers", "embed", "developers.embed"),
  card("/settings/developers", "automation-secrets", "developers.secrets"),

  card("/settings/security", "require-2fa", "security.force2fa"),
  card("/settings/security", "access-controls", "security.access"),
  card("/settings/security", "sso", "security.sso"),
  card("/settings/security", "login-methods", "security.loginMethods"),
  card("/settings/security", "scim", "security.scim"),
  card("/settings/security", "audit-log", "security.auditLog"),

  card("/settings/legal", "legal-entity", "legal.entity", editsSettings),
  card("/settings/legal", "data-retention", "legal.retention", editsSettings),
  card("/settings/legal", "legal-consent", "legal.consent", editsSettings),
  card("/settings/legal", "legal-pages", "legal.pages", editsSettings),
  card("/settings/legal", "candidate-follow-up", "legal.followUp", editsSettings),
  card("/settings/legal", "self-identification", "hiring.selfIdentification", editsSettings),
  card("/settings/legal", "hiring-notices", "hiring.notices", editsSettings),
  card("/settings/legal", "dsar-requests", "legal.dsar", { permission: "dsar:manage" }),

  card("/settings/updates", "harly-version", "updates.version", owner),
  card("/settings/updates", "rollback", "updates.rollback", owner),
  card("/settings/updates", "auto-update", "updates.auto", owner),
];

export type SettingsViewer = {
  canOpen(section: string): boolean;
  can(permission: Permission): boolean;
  isOwner: boolean;
  isDemo: boolean;
};

/** A viewer answered by the same section map the pages are guarded with. */
export function settingsViewer(
  permissions: readonly Permission[],
  { isOwner, isDemo }: { isOwner: boolean; isDemo: boolean },
): SettingsViewer {
  const can = (permission: Permission) => permissions.includes(permission);
  return {
    can,
    canOpen(section) {
      const required = SETTINGS_SECTION_PERMISSION[section];
      if (!required) return true;
      return Array.isArray(required) ? required.some(can) : can(required);
    },
    isOwner,
    isDemo,
  };
}

/** The entries this viewer may open. */
export function visibleSettings(
  entries: readonly SettingsEntry[],
  viewer: SettingsViewer,
): SettingsEntry[] {
  return entries.filter(
    (item) =>
      viewer.canOpen(item.section) &&
      (!item.permission || viewer.can(item.permission)) &&
      (!item.ownerOnly || viewer.isOwner) &&
      (!item.hiddenInDemo || !viewer.isDemo),
  );
}

/** Case, accents and in-word punctuation do not count: "E-Mail" is "email". */
function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/(?<=\p{L})[-'’.](?=\p{L})/gu, "");
}

/** Short words only match the start of a word, so "ia" does not find "social". */
function includesWord(text: string, word: string): boolean {
  if (word.length > 2) return text.includes(word);
  return text.split(/[^\p{L}\p{N}]+/u).some((token) => token.startsWith(word));
}

/**
 * Every word must appear, in any order, in the title, a synonym or the section
 * name. An exact title comes first, then title matches, then the rest.
 */
export function searchSettings(
  query: string,
  entries: readonly SettingsEntry[],
  t: SettingsTranslator,
  sectionName: (item: SettingsEntry) => string = () => "",
): SettingsEntry[] {
  const needle = fold(query).trim().replace(/\s+/g, " ");
  if (!needle) return [];
  const words = needle.split(" ");
  const all = (text: string) => words.every((word) => includesWord(text, word));
  return entries
    .flatMap((item) => {
      const title = fold(t(item.titleKey));
      const keywords = fold(t(item.keywordsKey));
      if (!all(`${title} ${keywords} ${fold(sectionName(item))}`)) return [];
      const score =
        title === needle ? 4
        : title.startsWith(needle) ? 3
        : all(title) ? 2
        : all(`${title} ${keywords}`) ? 1
        : 0;
      return [{ item, score }];
    })
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);
}
