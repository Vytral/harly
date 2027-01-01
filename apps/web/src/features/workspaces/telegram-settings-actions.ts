"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { db, workspaceSettings } from "@harly/db";

import { requirePermission } from "@/features/workspaces/permissions-server";
import { auditIntegration } from "@/features/integrations/audit";
import { clearIntegrationHealth } from "@/features/integrations/health/repository";
import { sanitizeIntegrationError } from "@/features/integrations/health/model";
import { encryptSecret, isEncryptionConfigured } from "@/lib/crypto";
import { createLogger } from "@/lib/logger";
import { getWorkspaceTelegramConfig } from "@/lib/telegram/config";
import {
  getTelegramBotInfo,
  sendTelegramMessage,
} from "@/lib/telegram/client";
import { telegramText } from "@/server/notify/dispatch";
import { isWebhookEvent } from "@/server/webhooks/events";
import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { testLimitMessage } from "@/features/integrations/send-test-limit";
import { getTranslations } from "@/i18n/server";

const log = createLogger("workspace-telegram-settings");

export type TelegramActionResult = { ok: boolean; error?: string };

const SETTINGS_PATH = "/settings/integrations";

const saveSchema = z.object({
  enabled: z.boolean(),
  // Optional: when blank, the previously stored token is kept.
  botToken: z.string().trim().max(200).optional(),
  chatId: z.string().trim().max(100),
  // The form ticks every event by default, and there are more than 20.
  events: z.array(z.string()).max(200),
});

export async function saveTelegramSettingsAction(input: {
  enabled: boolean;
  botToken?: string;
  chatId: string;
  events: string[];
}): Promise<TelegramActionResult> {
  assertNotDemo();
  const context = await requirePermission("integrations:manage");
  const t = await getTranslations("server.workspaces.telegramSettingsActions");

  if (!isEncryptionConfigured()) {
    return { ok: false, error: t("encryptionKeyMissing") };
  }

  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? t("invalidInput"),
    };
  }

  const { enabled, botToken, chatId, events } = parsed.data;
  const cleanEvents = events.filter(isWebhookEvent);

  const [existing] = await db
    .select({
      ciphertext: workspaceSettings.telegramBotTokenCiphertext,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, context.organization.id))
    .limit(1);
  const hasStored = Boolean(existing?.ciphertext);

  if (!botToken && !hasStored) {
    return { ok: false, error: t("botTokenRequired") };
  }
  if (enabled && !chatId) {
    return { ok: false, error: t("chatIdRequiredToEnable") };
  }

  const set: Partial<typeof workspaceSettings.$inferInsert> = {
    telegramEnabled: enabled,
    telegramChatId: chatId || null,
    telegramEvents: cleanEvents,
    updatedAt: new Date(),
  };

  if (botToken) {
    // Validate against Telegram before persisting , also captures the bot
    // username for the status display.
    try {
      const info = await getTelegramBotInfo(botToken);
      set.telegramBotUsername = info.username;
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? t("tokenRejectedWithReason", { reason: err.message })
            : t("tokenRejected"),
      };
    }
    const enc = encryptSecret(botToken);
    set.telegramBotTokenCiphertext = enc.ciphertext;
    set.telegramBotTokenIv = enc.iv;
    set.telegramBotTokenTag = enc.tag;
  }

  await db
    .insert(workspaceSettings)
    .values({ organizationId: context.organization.id, ...set })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set,
    });

  revalidatePath(SETTINGS_PATH);
  await auditIntegration(context, "telegram", "saved");
  return { ok: true };
}

export async function disconnectTelegramAction(): Promise<TelegramActionResult> {
  assertNotDemo();
  const context = await requirePermission("integrations:manage");

  await db
    .update(workspaceSettings)
    .set({
      telegramEnabled: false,
      telegramBotTokenCiphertext: null,
      telegramBotTokenIv: null,
      telegramBotTokenTag: null,
      telegramChatId: null,
      telegramBotUsername: null,
      telegramEvents: [],
      updatedAt: new Date(),
    })
    .where(eq(workspaceSettings.organizationId, context.organization.id));

  await clearIntegrationHealth(context.organization.id, "telegram");
  revalidatePath(SETTINGS_PATH);
  await auditIntegration(context, "telegram", "disconnected");
  return { ok: true };
}

/**
 * Send a test message. Uses the just-entered token/chat when provided (so
 * users can verify before saving), else the stored config.
 */
export async function sendTestTelegramAction(input: {
  botToken?: string;
  chatId?: string;
}): Promise<TelegramActionResult> {
  assertNotDemo();
  const context = await requirePermission("integrations:manage");
  const limited = await testLimitMessage(context.organization.id, "telegram");
  if (limited) return { ok: false, error: limited };
  await auditIntegration(context, "telegram", "tested");
  const t = await getTranslations("server.workspaces.telegramSettingsActions");

  let botToken = input.botToken?.trim() || null;
  let chatId = input.chatId?.trim() || null;

  if (!botToken || !chatId) {
    const stored = await getWorkspaceTelegramConfig(context.organization.id);
    botToken = botToken ?? stored?.botToken ?? null;
    chatId = chatId ?? stored?.chatId ?? null;
  }
  if (!botToken) return { ok: false, error: t("enterBotTokenToTest") };
  if (!chatId) return { ok: false, error: t("enterChatIdToTest") };

  // Only the saved configuration is health-tracked. An unsaved token that
  // fails must not mark the integration as needing reconnect.
  const saved = await getWorkspaceTelegramConfig(context.organization.id);
  const testsSavedConfig = saved?.botToken === botToken && saved.chatId === chatId;

  try {
    await sendTelegramMessage({
      botToken,
      chatId,
      workspaceId: testsSavedConfig ? context.organization.id : undefined,
      text: telegramText("application.created", {
        candidate: { name: "Jordan Rivera (test)" },
        job: { title: "Senior Engineer" },
      }),
    });
    return { ok: true };
  } catch (err) {
    log.error(err, "sendTestTelegramAction failed");
    return {
      ok: false,
      error: sanitizeIntegrationError(err),
    };
  }
}
