"use server";

import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getTranslations } from "@/i18n/server";

import { db, workspaceSettings } from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getWorkspaceAiStatus } from "@/lib/ai/config";
import { AI_PROVIDERS } from "@/lib/ai/providers";
import { logAuditEvent } from "@/lib/audit-log";
import { revalidatePublicBoard } from "@/lib/public-urls";

import {
  ACCOMMODATION_CHANNELS,
  MAX_ACCOMMODATION_TEXT,
  validAccommodationValue,
} from "./accommodation-contact";
import { aiNoticeSentences, nextNoticeVersions } from "./ai-notice";
import {
  hiringComplianceSettingsSchema,
  readHiringComplianceSettings,
  type HiringComplianceSettings,
} from "./config";
import { isAiUsable } from "@/lib/ai/availability-shared";

export type ComplianceSettingsResult = { ok: boolean; error?: string };

/**
 * Save one part of the compliance settings. Only the `compliance` key of the
 * career page config is written, so the career page builder and this card
 * never overwrite each other.
 */
export async function saveHiringComplianceSettingsAction(
  input: Partial<HiringComplianceSettings>,
): Promise<ComplianceSettingsResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("server.compliance.actions");

  const workspaceId = context.organization.id;
  let next: HiringComplianceSettings;
  try {
    const saved = await db.transaction(async (tx) => {
      // Locked, so two saves cannot both build the notice history from one past.
      await tx.insert(workspaceSettings).values({ organizationId: workspaceId }).onConflictDoNothing();
      const [row] = await tx
        .select({ config: workspaceSettings.careerPageConfig })
        .from(workspaceSettings)
        .where(eq(workspaceSettings.organizationId, workspaceId))
        .for("update");
      const current = readHiringComplianceSettings(row?.config);
      const parsed = hiringComplianceSettingsSchema.safeParse({
        selfIdentification: input.selfIdentification ?? current.selfIdentification,
        notices: input.notices ?? current.notices,
      });
      if (!parsed.success) return null;
      // The history is the server's: whatever the form sends back is dropped.
      const ai = parsed.data.notices.aiInHiring;
      ai.versions = nextNoticeVersions(current.notices.aiInHiring, ai, new Date());
      const json = JSON.stringify(parsed.data);
      await tx
        .update(workspaceSettings)
        .set({
          careerPageConfig: sql`jsonb_set(coalesce(${workspaceSettings.careerPageConfig}, '{}'::jsonb), '{compliance}', ${json}::jsonb, true)`,
          updatedAt: new Date(),
        })
        .where(eq(workspaceSettings.organizationId, workspaceId));
      return parsed.data;
    });
    if (!saved) return { ok: false, error: t("invalidSettings") };
    next = saved;
  } catch {
    return { ok: false, error: t("saveFailed") };
  }

  const changed: string[] = [];
  if (input.selfIdentification) changed.push("self_identification");
  if (input.notices) changed.push("notices");
  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "settings.hiring_compliance_updated",
    severity: "info",
    metadata: {
      changed,
      selfIdentificationEnabled: next.selfIdentification.enabled,
      selfIdentificationRegion: next.selfIdentification.region,
      notices: Object.fromEntries(
        Object.entries(next.notices).map(([kind, notice]) => [kind, notice.enabled]),
      ),
    },
  });

  revalidatePath("/settings/hiring");
  revalidatePublicBoard(context.organization.slug);
  return { ok: true };
}

const accommodationSchema = z.object({
  text: z.string().trim().max(MAX_ACCOMMODATION_TEXT),
  channel: z.enum(ACCOMMODATION_CHANNELS).nullable(),
  value: z.string().trim().max(2000),
});

/** The contact candidates see under "Need an adjustment?". Empty shows nothing. */
export async function saveAccommodationContactAction(
  input: z.input<typeof accommodationSchema>,
): Promise<ComplianceSettingsResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("server.compliance.actions");
  const parsed = accommodationSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("invalidSettings") };
  const { text, channel, value } = parsed.data;
  if (channel && !validAccommodationValue(channel, value)) {
    return { ok: false, error: t(`accommodation.${channel}`) };
  }
  const set = {
    accommodationContactText: text || null,
    accommodationContactChannel: channel,
    accommodationContactValue: channel ? value : null,
  };

  try {
    await db
      .insert(workspaceSettings)
      .values({ organizationId: context.organization.id, ...set })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { ...set, updatedAt: new Date() } });
  } catch {
    return { ok: false, error: t("saveFailed") };
  }

  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "settings.accommodation_contact_updated",
    severity: "info",
    metadata: { text: Boolean(text), channel },
  });
  revalidatePath("/settings/hiring");
  revalidatePublicBoard(context.organization.slug);
  return { ok: true };
}

/**
 * A first text for the AI notice, from how this workspace is set up. Nothing is
 * saved: whoever asked edits it and turns it on.
 */
export async function draftAiNoticeAction(): Promise<string> {
  const context = await requirePermission("settings:edit");
  const t = await getTranslations("features.compliance.aiNotice");
  const status = await getWorkspaceAiStatus(context.organization.id);
  const usesAi = isAiUsable(status) && status.provider;
  return aiNoticeSentences({
    company: context.organization.name,
    provider: usesAi ? (AI_PROVIDERS.find((entry) => entry.id === status.provider)?.label ?? status.provider) : null,
    anonymized: status.resumeAnonymization,
  })
    .map((sentence) => t(sentence.key, "values" in sentence ? sentence.values : undefined))
    .join(" ");
}
