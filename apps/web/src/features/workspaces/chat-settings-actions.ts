"use server";

import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { db, workspaceSettings } from "@harly/db";

import { requirePermission } from "@/features/workspaces/permissions-server";
import { clearIntegrationHealth } from "@/features/integrations/health/repository";
import { auditIntegration } from "@/features/integrations/audit";
import { encryptSecret, isEncryptionConfigured } from "@/lib/crypto";
import {
  getWorkspaceChatConfig,
  isChatProviderId,
  type ChatProviderId,
} from "@/lib/notify/config";
import { sendChatMessage } from "@/server/notify/dispatch";
import { isWebhookEvent } from "@/server/webhooks/events";
import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { isTeamsWebhookUrl, teamsSupported } from "@/lib/notify/teams-url";
import { testLimitMessage } from "@/features/integrations/send-test-limit";

export type ChatSettingsActionResult = { ok: boolean; error?: string };

const SETTINGS_PATH = "/settings/integrations";

/**
 * Allowed webhook hosts per provider. Locking the host prevents the encrypted
 * URL field from being abused as a server-side request forgery (SSRF) primitive
 * , Harly will only ever POST to the real Slack, Discord and Teams endpoints.
 * A Teams address has a host per environment: see `isTeamsWebhookUrl`.
 */
const ALLOWED_HOSTS: Record<Exclude<ChatProviderId, "teams">, string[]> = {
  slack: ["hooks.slack.com"],
  discord: ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"],
};

type Translate = (key: string, values?: Record<string, string | number>) => string;

function validateWebhookUrl(
  provider: ChatProviderId,
  url: string,
  t: Translate,
): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return t("invalidWebhookUrl");
  }
  if (parsed.protocol !== "https:") return t("webhookHttpsRequired");
  if (provider === "teams") {
    if (!teamsSupported()) return t("teamsNeedsNode");
    return isTeamsWebhookUrl(url) ? null : t("teamsWebhookHost");
  }
  if (!ALLOWED_HOSTS[provider].includes(parsed.hostname)) {
    return provider === "slack"
      ? t("slackWebhookHost")
      : t("discordWebhookHost");
  }
  return null;
}

const saveSchema = z.object({
  enabled: z.boolean(),
  provider: z.enum(["slack", "discord", "teams"]),
  webhookUrl: z.string().trim().max(2000).optional(),
  // The form ticks every event by default, and there are more than 20.
  events: z.array(z.string()).max(200),
  /** Agreement to drop another provider's saved webhook. */
  replace: z.boolean().optional(),
});

/** Audit and health name of a chat provider. The old Slack webhook counts as Discord's page. */
const integrationKeyOf = (provider: string) => (provider === "teams" ? "teams" : "discord");

export async function saveChatSettingsAction(input: {
  enabled: boolean;
  provider: ChatProviderId;
  webhookUrl?: string;
  events: string[];
  replace?: boolean;
}): Promise<ChatSettingsActionResult> {
  assertNotDemo();
  const context = await requirePermission("integrations:manage");
  const t = await getTranslations("server.workspaces.chatSettingsActions");

  if (!isEncryptionConfigured()) {
    return { ok: false, error: t("encryptionKeyMissing") };
  }

  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? t("invalidInput") };
  }

  const { enabled, provider, webhookUrl, events, replace } = parsed.data;
  const cleanEvents = events.filter(isWebhookEvent);

  // Determine whether a webhook is already stored.
  const [existing] = await db
    .select({
      ciphertext: workspaceSettings.chatWebhookCiphertext,
      provider: workspaceSettings.chatProvider,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, context.organization.id))
    .limit(1);
  // A stored address belongs to its provider and is never sent another's messages.
  const hasStored = Boolean(existing?.ciphertext) && existing?.provider === provider;
  const replaced = existing?.ciphertext && existing.provider !== provider ? existing.provider : null;

  const set: Partial<typeof workspaceSettings.$inferInsert> = {
    chatEnabled: enabled,
    chatProvider: provider,
    chatEvents: cleanEvents,
    updatedAt: new Date(),
  };

  if (replaced && !webhookUrl) return { ok: false, error: t("webhookUrlRequired") };
  if (replaced && !replace) return { ok: false, error: t("replaceNotConfirmed") };

  if (webhookUrl && webhookUrl.length > 0) {
    const error = validateWebhookUrl(provider, webhookUrl, t);
    if (error) return { ok: false, error };
    const enc = encryptSecret(webhookUrl);
    set.chatWebhookCiphertext = enc.ciphertext;
    set.chatWebhookIv = enc.iv;
    set.chatWebhookTag = enc.tag;
  } else if (enabled && !hasStored) {
    return { ok: false, error: t("webhookUrlRequired") };
  }

  await db
    .insert(workspaceSettings)
    .values({
      organizationId: context.organization.id,
      ...set,
    })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set,
    });

  revalidatePath(SETTINGS_PATH);
  if (replaced && integrationKeyOf(replaced) !== integrationKeyOf(provider)) {
    await clearIntegrationHealth(context.organization.id, integrationKeyOf(replaced));
    await auditIntegration(context, integrationKeyOf(replaced), "disconnected");
  }
  await auditIntegration(context, integrationKeyOf(provider), "saved");
  return { ok: true };
}

export async function disableChatAction(provider: ChatProviderId): Promise<ChatSettingsActionResult> {
  assertNotDemo();
  const context = await requirePermission("integrations:manage");

  await db
    .update(workspaceSettings)
    .set({ chatEnabled: false, updatedAt: new Date() })
    .where(
      and(
        eq(workspaceSettings.organizationId, context.organization.id),
        eq(workspaceSettings.chatProvider, provider),
      ),
    );

  revalidatePath(SETTINGS_PATH);
  await clearIntegrationHealth(context.organization.id, integrationKeyOf(provider));
  await auditIntegration(context, integrationKeyOf(provider), "disconnected");
  return { ok: true };
}

/**
 * Send a test message. Uses the just-entered URL when provided (so users can
 * verify before saving), else the stored config.
 */
export async function sendTestChatAction(input: {
  provider: ChatProviderId;
  webhookUrl?: string;
}): Promise<ChatSettingsActionResult> {
  assertNotDemo();
  const context = await requirePermission("integrations:manage");
  const key = integrationKeyOf(input.provider);
  const limited = await testLimitMessage(context.organization.id, key);
  if (limited) return { ok: false, error: limited };
  await auditIntegration(context, key, "tested");
  const t = await getTranslations("server.workspaces.chatSettingsActions");

  if (!isChatProviderId(input.provider)) {
    return { ok: false, error: t("unknownProvider") };
  }

  let webhookUrl = input.webhookUrl?.trim();
  if (webhookUrl) {
    const error = validateWebhookUrl(input.provider, webhookUrl, t);
    if (error) return { ok: false, error };
  } else {
    const stored = await getWorkspaceChatConfig(context.organization.id);
    if (!stored || stored.provider !== input.provider) return { ok: false, error: t("noWebhookConfigured") };
    webhookUrl = stored.webhookUrl;
  }

  const result = await sendChatMessage(
    { provider: input.provider, webhookUrl, events: [] },
    "application.created",
    {
      candidate: { name: "Jordan Rivera (test)" },
      job: { title: "Senior Engineer" },
    },
  );

  if (!result.ok) {
    return {
      ok: false,
      error:
        result.error ??
        (result.status
          ? t("providerReturnedStatus", { status: result.status })
          : t("providerReturnedError")),
    };
  }
  return { ok: true };
}
