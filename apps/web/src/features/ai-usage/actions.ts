"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { db, workspaceSettings } from "@harly/db";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { judgeCandidateWithAI } from "@/lib/ai/surfaces/score-candidate";
import { redactTestError } from "@/lib/ai/test-error";
import { logAuditEvent } from "@/lib/audit-log";
import { enforceRateLimit } from "@/server/api/ratelimit";

import { SAMPLE_CRITERIA, SAMPLE_INPUT } from "./sample";

const limitsSchema = z.object({
  monthlyTokenLimit: z.number().int().positive().max(1_000_000_000_000).nullable(),
  concurrency: z.number().int().min(1).max(64).nullable(),
});

export type AiLimitsResult = { ok: true } | { ok: false; error: string };

export async function saveAiLimitsAction(input: {
  monthlyTokenLimit: number | null;
  concurrency: number | null;
}): Promise<AiLimitsResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const parsed = limitsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: (await getTranslations("server.aiUsage"))("invalidLimits") };
  }
  const values = {
    aiMonthlyTokenLimit: parsed.data.monthlyTokenLimit,
    aiConcurrency: parsed.data.concurrency,
  };
  await db
    .insert(workspaceSettings)
    .values({ organizationId: context.organization.id, ...values })
    .onConflictDoUpdate({
      target: workspaceSettings.organizationId,
      set: { ...values, updatedAt: new Date() },
    });
  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "settings.ai_limits_updated",
    resourceType: "workspace",
    resourceId: context.organization.id,
    metadata: parsed.data,
  });
  revalidatePath("/settings/ai/usage");
  return { ok: true };
}

export type AiModelTestResult =
  | { ok: true; seconds: number; reportsUsage: boolean }
  | { ok: false; error: string };

/**
 * Scores a made-up person against two made-up criteria with the saved model, as
 * an evaluation would. No candidate or job of the workspace is read.
 */
export async function testAiModelAction(): Promise<AiModelTestResult> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const workspaceId = context.organization.id;
  const t = await getTranslations("server.aiUsage");
  try {
    await enforceRateLimit(`ai-model-test:${workspaceId}`, { limit: 5, windowMs: 10 * 60_000 });
  } catch {
    return { ok: false, error: t("testRateLimited") };
  }
  const config = await getWorkspaceAiConfig(workspaceId);
  if (!config) return { ok: false, error: t("testNotConfigured") };

  let reportsUsage = true;
  const started = Date.now();
  try {
    await judgeCandidateWithAI(config, SAMPLE_INPUT, SAMPLE_CRITERIA, {
      workspaceId,
      surface: "connection_test",
      // An administrator must be able to test with the month spent.
      grant: { admitted: true },
      onRecorded: (_tokens, _stored, estimated) => {
        if (estimated) reportsUsage = false;
      },
    });
  } catch (error) {
    return { ok: false, error: t("testFailed", { reason: redactTestError(error, config.apiKey, t("testNoReason")) }) };
  }
  return { ok: true, seconds: Math.round((Date.now() - started) / 100) / 10, reportsUsage };
}
