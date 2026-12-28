"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { auditLogs, db, workspaceSettings } from "@harly/db";

import { requirePermission } from "@/features/workspaces/permissions-server";
import { assertNotDemo } from "@/features/demo/assert-not-demo";

const schema = z.object({
  consentMonths: z.number().int().min(1).max(120).nullable(),
  surveyEnabled: z.boolean(),
});

export async function saveCandidateFollowUpAction(input: z.input<typeof schema>): Promise<{ ok: boolean }> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false };
  const values = {
    talentConsentMonths: parsed.data.consentMonths,
    candidateSurveyEnabled: parsed.data.surveyEnabled,
  };
  await db.transaction(async (tx) => {
    await tx
      .insert(workspaceSettings)
      .values({ organizationId: context.organization.id, ...values })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { ...values, updatedAt: new Date() } });
    await tx.insert(auditLogs).values({
      workspaceId: context.organization.id,
      actorId: context.user.id,
      actorEmail: context.user.email,
      action: "settings.candidate_follow_up_updated",
      resourceType: "workspace_settings",
      resourceId: context.organization.id,
      metadata: parsed.data,
    });
  });
  revalidatePath("/settings/legal");
  return { ok: true };
}
