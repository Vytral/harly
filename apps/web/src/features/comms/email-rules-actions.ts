"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { assertNotDemo } from "@/features/demo/assert-not-demo";
import { actorHasPermission } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requireJobPermission, requirePermission } from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";

import { previewCandidateStageEmail } from "./email-preview";
import { getStageEmailRules, saveCandidateEmailSettings, setJobStageEmailRule } from "./email-rules";
import {
  candidateEmailChangesSchema,
  jobStageEmailRuleSchema,
  previewLocaleSchema,
  type CandidateEmailChanges,
  type CandidateEmailSettings,
  type StageEmailRules,
} from "./email-rules-shared";

export type SaveCandidateEmailState =
  | { ok: true; settings: CandidateEmailSettings }
  | { ok: false; error: "invalid" }
  | { ok: false; error: "conflict"; settings: CandidateEmailSettings };

export async function saveCandidateEmailSettingsAction(
  input: CandidateEmailChanges,
): Promise<SaveCandidateEmailState> {
  assertNotDemo();
  const context = await requirePermission("settings:edit");
  const parsed = candidateEmailChangesSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const result = await saveCandidateEmailSettings(context.organization.id, parsed.data);
  if (!result.ok) return { ok: false, error: "conflict", settings: result.settings };

  const { policy, receivedEmail, delayMinutes, senderMode, senderName } = result.changed;
  if (Object.keys(result.changed).length > 0) {
    await logAuditEvent({
      workspaceId: context.organization.id,
      actorId: context.user.id,
      actorEmail: context.user.email,
      action: "settings.candidate_emails_updated",
      severity: "info",
      // Flat: the audit sanitizer drops deeper objects. The free-text name is not copied.
      metadata: {
        ...(policy ? { policyFrom: policy.from, policyTo: policy.to } : {}),
        ...(receivedEmail ? { receivedEmailTo: receivedEmail.to } : {}),
        ...(delayMinutes ? { delayFrom: delayMinutes.from, delayTo: delayMinutes.to } : {}),
        ...(senderMode ? { senderModeFrom: senderMode.from, senderModeTo: senderMode.to } : {}),
        ...(senderName ? { senderNameChanged: true } : {}),
      },
    });
    revalidatePath("/settings/email");
  }
  return { ok: true, settings: result.settings };
}

/** For the settings card. The candidate in it is invented. */
export async function previewCandidateEmailAction(locale: string) {
  const context = await requirePermission("settings:edit");
  return previewCandidateStageEmail({
    workspaceId: context.organization.id,
    workspaceName: context.organization.name,
    locale: previewLocaleSchema.parse(locale),
  });
}

/** What a job's stages inherit, for the stage editor. */
export async function loadStageEmailRulesAction(jobId: string): Promise<StageEmailRules> {
  const id = z.uuid().parse(jobId);
  const context = await requireJobPermission("jobs:view", id);
  const [rules, actor] = await Promise.all([
    getStageEmailRules(context.organization.id, id),
    resolveSearchActor(),
  ]);
  return { ...rules, canChangeWorkspace: actorHasPermission(actor, "settings:edit") };
}

export async function saveJobStageEmailRuleAction(
  input: z.infer<typeof jobStageEmailRuleSchema>,
): Promise<{ ok: true; rules: StageEmailRules } | { ok: false; rules: StageEmailRules }> {
  const { jobId, from, to } = jobStageEmailRuleSchema.parse(input);
  const context = await requireJobPermission("jobs:edit", jobId);
  const workspaceId = context.organization.id;
  const saved = await setJobStageEmailRule({ workspaceId, jobId, from, to });
  if (saved && from !== to) {
    await logAuditEvent({
      workspaceId,
      actorId: context.user.id,
      actorEmail: context.user.email,
      action: "job.stage_email_rule_updated",
      resourceType: "job",
      resourceId: jobId,
      severity: "info",
      metadata: { from: from ?? "inherit", to: to ?? "inherit" },
    });
    revalidatePath("/settings/email");
  }
  return { ok: saved, rules: await getStageEmailRules(workspaceId, jobId) };
}
