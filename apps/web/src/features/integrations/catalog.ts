/**
 * One manifest per integration. The hub, the health keys, the marketplace
 * status, settings search and the notices derive from this list, and the server
 * half (`providers.ts`) must have an entry for every key: the types and
 * `catalog.test.ts` refuse an incomplete one.
 *
 * Pure data, safe to import from client components.
 */

import type { Permission } from "@/features/workspaces/permissions";
import type { IntegrationSlug } from "@/features/workspaces/integrations-registry";

export type IntegrationKind =
  | "calendar"
  | "video"
  | "chat"
  | "signature"
  | "booking"
  | "email"
  | "ai"
  | "security";

export type IntegrationManifest = {
  key: string;
  /** English, for logs and fallbacks; screens use `features.integrationsHub.names`. */
  name: string;
  kind: IntegrationKind;
  /** Marketplace entries that are this connection. */
  slugs: readonly IntegrationSlug[];
  /** False when each slug is a different provider and only one can be active. */
  slugsShareState: boolean;
  /** Where it is set up. */
  configureHref: string;
  /** All needed to repair it: these people get the notice. */
  permissions: readonly Permission[];
  auth: "oauth" | "api_key" | "password" | "webhook_url" | "server_url" | "bot_token";
  /** Acts as one person's account at the provider. */
  personal: boolean;
  /** Where the settings actions live, relative to `features/workspaces`. */
  settingsActions: string;
};

const manage = ["integrations:manage"] as const;
/** The pages under Settings > Email also ask for `settings:edit`. */
const emailAdmin = ["integrations:manage", "settings:edit"] as const;

const oauthPage = (slug: IntegrationSlug) => `/settings/integrations/${slug}`;

export const INTEGRATION_CATALOG = [
  {
    key: "zoom",
    name: "Zoom",
    kind: "video",
    slugs: ["zoom"],
    slugsShareState: true,
    configureHref: oauthPage("zoom"),
    permissions: manage,
    auth: "oauth",
    personal: true,
    settingsActions: "zoom-settings-actions.ts",
  },
  {
    key: "gcal",
    name: "Google Calendar & Meet",
    kind: "calendar",
    slugs: ["google-calendar", "google-meet"],
    slugsShareState: true,
    configureHref: oauthPage("google-calendar"),
    permissions: manage,
    auth: "oauth",
    personal: true,
    settingsActions: "gcal-settings-actions.ts",
  },
  {
    key: "outlook",
    name: "Microsoft 365",
    kind: "calendar",
    slugs: ["outlook-calendar", "microsoft-teams", "outlook"],
    slugsShareState: true,
    configureHref: oauthPage("outlook-calendar"),
    permissions: manage,
    auth: "oauth",
    personal: true,
    settingsActions: "outlook-settings-actions.ts",
  },
  {
    key: "slack",
    name: "Slack",
    kind: "chat",
    slugs: ["slack"],
    slugsShareState: true,
    configureHref: oauthPage("slack"),
    permissions: manage,
    auth: "oauth",
    personal: false,
    settingsActions: "slack-settings-actions.ts",
  },
  {
    key: "telegram",
    name: "Telegram",
    kind: "chat",
    slugs: ["telegram"],
    slugsShareState: true,
    configureHref: oauthPage("telegram"),
    permissions: manage,
    auth: "bot_token",
    personal: false,
    settingsActions: "telegram-settings-actions.ts",
  },
  {
    key: "jitsi",
    name: "Jitsi Meet",
    kind: "video",
    slugs: ["jitsi"],
    slugsShareState: true,
    configureHref: oauthPage("jitsi"),
    permissions: manage,
    auth: "server_url",
    personal: false,
    settingsActions: "jitsi-settings-actions.ts",
  },
  {
    key: "docuseal",
    name: "DocuSeal",
    kind: "signature",
    slugs: ["docuseal"],
    slugsShareState: true,
    configureHref: oauthPage("docuseal"),
    permissions: manage,
    auth: "api_key",
    personal: false,
    settingsActions: "esign-settings-actions.ts",
  },
  {
    key: "ai",
    name: "AI provider",
    kind: "ai",
    slugs: [],
    slugsShareState: true,
    configureHref: "/settings/ai/configure",
    permissions: ["settings:edit"],
    auth: "api_key",
    personal: false,
    settingsActions: "ai-settings-actions.ts",
  },
  {
    key: "cal",
    name: "Cal.com",
    kind: "booking",
    slugs: ["cal"],
    slugsShareState: true,
    configureHref: oauthPage("cal"),
    permissions: manage,
    auth: "api_key",
    personal: false,
    settingsActions: "cal-settings-actions.ts",
  },
  {
    key: "discord",
    name: "Discord",
    kind: "chat",
    slugs: ["discord"],
    slugsShareState: true,
    configureHref: oauthPage("discord"),
    permissions: manage,
    auth: "webhook_url",
    personal: false,
    settingsActions: "chat-settings-actions.ts",
  },
  {
    key: "teams",
    name: "Microsoft Teams",
    kind: "chat",
    slugs: ["teams-notifications"],
    slugsShareState: true,
    configureHref: oauthPage("teams-notifications"),
    permissions: manage,
    auth: "webhook_url",
    personal: false,
    settingsActions: "chat-settings-actions.ts",
  },
  {
    key: "email",
    name: "Email sending",
    kind: "email",
    slugs: [],
    slugsShareState: true,
    configureHref: "/settings/email/configure",
    permissions: emailAdmin,
    auth: "api_key",
    personal: false,
    settingsActions: "email-settings-actions.ts",
  },
  {
    key: "mailbox",
    name: "Mailbox (IMAP)",
    kind: "email",
    slugs: [],
    slugsShareState: true,
    configureHref: "/settings/email/replies",
    permissions: emailAdmin,
    auth: "password",
    personal: false,
    settingsActions: "mailbox-settings-actions.ts",
  },
  {
    key: "captcha",
    name: "Bot protection",
    kind: "security",
    slugs: ["turnstile", "recaptcha", "hcaptcha"],
    slugsShareState: false,
    configureHref: oauthPage("turnstile"),
    permissions: manage,
    auth: "api_key",
    personal: false,
    settingsActions: "captcha-settings-actions.ts",
  },
] as const satisfies readonly IntegrationManifest[];

export type IntegrationKey = (typeof INTEGRATION_CATALOG)[number]["key"];

export const INTEGRATION_KEYS: readonly IntegrationKey[] = INTEGRATION_CATALOG.map((entry) => entry.key);

export function integrationManifest(key: IntegrationKey): IntegrationManifest {
  return INTEGRATION_CATALOG.find((entry) => entry.key === key)!;
}

export function isIntegrationKey(value: string): value is IntegrationKey {
  return (INTEGRATION_KEYS as readonly string[]).includes(value);
}

/** Marketplace entries that are not a connection anybody can lose. */
export const UNTRACKED_SLUGS: Partial<Record<IntegrationSlug, string>> = {
  "harly-sign": "built in, nothing to connect",
  gmail: "coming soon",
  linkedin: "coming soon",
  zapier: "a link to the developer settings",
  webhooks: "owned by Developers > Webhooks",
};
