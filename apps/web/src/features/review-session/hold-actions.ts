"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { db, workspaceSettings } from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { logAuditEvent } from "@/lib/audit-log";

import { MAX_HOLD_MINUTES } from "./shared";

export type ReviewHoldState = { ok: boolean; error?: string } | null;

const minutesSchema = z
  .string()
  .trim()
  .regex(/^\d*$/)
  .transform((value) => (value === "" ? null : Number(value)))
  .pipe(z.number().int().max(MAX_HOLD_MINUTES).nullable());

/** Empty stores NULL, the default of 10 minutes. Rejections already made keep their time. */
export async function saveReviewHoldAction(
  _previous: ReviewHoldState,
  form: FormData,
): Promise<ReviewHoldState> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const parsed = minutesSchema.safeParse(form.get("minutes"));
  if (!parsed.success) {
    const t = await getTranslations("features.reviewSession.holdSetting");
    return { ok: false, error: t("invalid", { max: MAX_HOLD_MINUTES }) };
  }
  const minutes = parsed.data;
  await db
    .insert(workspaceSettings)
    .values({ organizationId: context.organization.id, reviewRejectionHoldMinutes: minutes })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { reviewRejectionHoldMinutes: minutes, updatedAt: new Date() },
    });
  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "settings.review_rejection_hold_updated",
    severity: "info",
    metadata: { minutes },
  });
  revalidatePath("/settings/hiring");
  return { ok: true };
}
