"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { db, mailboxes } from "@harly/db";

import { requirePermission } from "@/features/workspaces/permissions-server";
import { clearIntegrationHealth } from "@/features/integrations/health/repository";
import { auditIntegration } from "@/features/integrations/audit";
import { encryptSecret, isEncryptionConfigured } from "@/lib/crypto";
import { pinMailHost } from "@/lib/mailbox/host-policy";
import { syncMailbox } from "@/lib/mailbox/sync";

const schema = z.object({
  enabled: z.boolean(),
  address: z.string().email(),
  imapHost: z.string().trim().min(1).max(255),
  imapPort: z.coerce.number().int().min(1).max(65535),
  imapTls: z.boolean(),
  imapUser: z.string().trim().min(1).max(255),
  imapPassword: z.string().max(500).optional(),
  sourceFolder: z.string().trim().min(1).max(255),
  smtpHost: z.string().trim().min(1).max(255),
  smtpPort: z.coerce.number().int().min(1).max(65535),
  smtpTls: z.boolean(),
  smtpUser: z.string().trim().min(1).max(255),
  smtpPassword: z.string().max(500).optional(),
  sentFolder: z.string().trim().max(255).optional(),
});

import { assertNotDemo } from "@/features/demo/assert-not-demo";

export type MailboxActionResult = { ok: boolean; error?: string };

export async function saveMailboxSettingsAction(
  input: z.input<typeof schema>,
): Promise<MailboxActionResult> {
  assertNotDemo();
  const context = await requirePermission("integrations:manage");
  const t = await getTranslations("server.workspaces.mailboxSettingsActions");
  if (!isEncryptionConfigured())
    return { ok: false, error: t("encryptionNotConfigured") };
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? t("invalidSettings"),
    };
  const value = parsed.data;
  try {
    await pinMailHost(value.imapHost);
    await pinMailHost(value.smtpHost);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : t("invalidSettings"),
    };
  }
  const [existing] = await db
    .select()
    .from(mailboxes)
    .where(eq(mailboxes.workspaceId, context.organization.id))
    .limit(1);
  if (!existing && (!value.imapPassword || !value.smtpPassword))
    return { ok: false, error: t("passwordsRequired") };
  const imap = value.imapPassword ? encryptSecret(value.imapPassword) : null;
  const smtp = value.smtpPassword ? encryptSecret(value.smtpPassword) : null;
  const columns = {
    address: value.address,
    enabled: value.enabled,
    imapHost: value.imapHost,
    imapPort: value.imapPort,
    imapTls: value.imapTls,
    imapUser: value.imapUser,
    sourceFolder: value.sourceFolder,
    smtpHost: value.smtpHost,
    smtpPort: value.smtpPort,
    smtpTls: value.smtpTls,
    smtpUser: value.smtpUser,
    sentFolder: value.sentFolder || null,
    ...(imap
      ? {
          imapPasswordCiphertext: imap.ciphertext,
          imapPasswordIv: imap.iv,
          imapPasswordTag: imap.tag,
        }
      : {}),
    ...(smtp
      ? {
          smtpPasswordCiphertext: smtp.ciphertext,
          smtpPasswordIv: smtp.iv,
          smtpPasswordTag: smtp.tag,
        }
      : {}),
  };
  if (existing)
    await db
      .update(mailboxes)
      .set(columns)
      .where(eq(mailboxes.id, existing.id));
  else
    await db
      .insert(mailboxes)
      .values({
        workspaceId: context.organization.id,
        ...columns,
        imapPasswordCiphertext: imap!.ciphertext,
        imapPasswordIv: imap!.iv,
        imapPasswordTag: imap!.tag,
        smtpPasswordCiphertext: smtp!.ciphertext,
        smtpPasswordIv: smtp!.iv,
        smtpPasswordTag: smtp!.tag,
      });
  revalidatePath("/settings/email");
  revalidatePath("/dashboard/inbox");
  await auditIntegration(context, "mailbox", "saved");
  return { ok: true };
}

export async function testMailboxConnectionAction(): Promise<MailboxActionResult> {
  assertNotDemo();
  const context = await requirePermission("integrations:manage");
  await auditIntegration(context, "mailbox", "tested");
  const t = await getTranslations("server.workspaces.mailboxSettingsActions");
  try {
    await syncMailbox(context.organization.id);
    revalidatePath("/settings/email");
    return { ok: true };
  } catch {
    // Raw socket / protocol errors can reveal what is listening on an internal
    // address, so the caller only learns that the test failed.
    return { ok: false, error: t("connectionTestFailed") };
  }
}

export async function disableMailboxSettingsAction(): Promise<MailboxActionResult> {
  assertNotDemo();
  const context = await requirePermission("integrations:manage");

  await db
    .update(mailboxes)
    .set({ enabled: false, lastError: null, updatedAt: new Date() })
    .where(eq(mailboxes.workspaceId, context.organization.id));

  revalidatePath("/settings/email");
  revalidatePath("/dashboard/inbox");
  await clearIntegrationHealth(context.organization.id, "mailbox");
  await auditIntegration(context, "mailbox", "disconnected");
  return { ok: true };
}
