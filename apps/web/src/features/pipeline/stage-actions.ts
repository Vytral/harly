"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getTranslations } from "@/i18n/server";

import { ApiError } from "@harly/api";
import {
  jobStageArchiveSchema,
  jobStageCreateSchema,
  jobStageReorderSchema,
  jobStageUpdateSchema,
} from "@harly/validators";

import { logAuditEvent } from "@/lib/audit-log";
import { sameTeamNotice, teamNoticeAudit } from "@/features/comms/team-notice";
import { createLogger } from "@/lib/logger";
import { requireJobPermission } from "@/features/workspaces/permissions-server";

import {
  archiveStage,
  createStage,
  deleteStage,
  listJobStages,
  reorderStages,
  updateStage,
} from "./stage-lifecycle";
import {
  stageSettingInputShape,
  stageSettingPatch,
  type StageSettingPatch,
} from "./stage-editor/sections/settings";

/**
 * Server actions behind the stage editor and pipeline board. They enforce
 * job-scoped `jobs:edit` (or `jobs:view` for reads) and return a result object
 * instead of throwing, so the client can show the message. Only async function
 * exports are allowed in this file; shared types live in stage-lifecycle.ts.
 */

const log = createLogger("pipeline");

const jobIdSchema = z.uuid();

const createInputSchema = jobStageCreateSchema.extend({ jobId: jobIdSchema });
// The stage editor's one save: name, colour and kind, plus each section's part.
const updateInputSchema = jobStageUpdateSchema.extend({
  jobId: jobIdSchema,
  stageId: z.uuid(),
  ...stageSettingInputShape(),
});
const reorderInputSchema = jobStageReorderSchema.extend({ jobId: jobIdSchema });
const archiveInputSchema = jobStageArchiveSchema.extend({
  jobId: jobIdSchema,
  stageId: z.uuid(),
});
const deleteInputSchema = z.object({ jobId: jobIdSchema, stageId: z.uuid() });
const listInputSchema = z.object({
  jobId: jobIdSchema,
  includeArchived: z.boolean().optional(),
});

type ActionFailure = { success: false; error: string };

/**
 * Translation keys for the lifecycle's static API messages. The lifecycle keeps
 * its English text because the public REST route returns it unchanged; the
 * action layer swaps in the recruiter's locale. Dynamic messages fall back to
 * the English text from the lifecycle.
 */
const STAGE_API_MESSAGE_KEYS = new Map<string, string>([
  ["This pipeline is busy with other changes. Retry in a moment.", "busy"],
  ["Job not found.", "jobNotFound"],
  ["Job stage not found.", "stageNotFound"],
  ["Stage name is required.", "nameRequired"],
  ["Provide at least one stage field to update.", "noFieldToUpdate"],
  ["A stage with this name already exists on this job.", "duplicateName"],
  ["Stage could not be created.", "createFailed"],
  ["Archived stages cannot be edited.", "archivedEdit"],
  ["orderedStageIds must list every active stage of the job exactly once.", "reorderIncomplete"],
  ["This stage is already archived.", "alreadyArchived"],
  ["A stage cannot be merged into itself.", "mergeIntoSelf"],
  ["Merge target stage not found.", "mergeTargetNotFound"],
  ["Merge target stage is archived.", "mergeTargetArchived"],
  ["This stage appears in application history. Archive it instead so history is kept.", "archiveHistory"],
  ["Scorecards were recorded at this stage. Archive it instead so they keep their stage.", "archiveScorecards"],
  ["Document requirements are attached to this stage. Archive it instead, or move the requirements first.", "archiveDocuments"],
  ["Automations reference this stage. Update those automations first, or archive the stage instead.", "archiveAutomations"],
  ["This stage is still referenced. Archive it instead.", "archiveReferenced"],
  [
    "Applications have already moved through this stage, and reports date hires and rejections from that history. Changing its kind to or from an outcome would rewrite it. Create a new stage of the kind you want and archive this one instead.",
    "kindChangeHistory",
  ],
  [
    "A pipeline needs at least one active stage that is not hired, rejected or withdrawn, so new applicants have somewhere to enter.",
    "shapeNoActiveStage",
  ],
  ["Stage names cannot be empty.", "shapeEmptyName"],
  ["The stage email rule changed while you were editing. Review it and try again.", "emailRuleChanged"],
  [
    "Who is told at this stage changed while you were editing. Review it and try again.",
    "teamNoticeChanged",
  ],
]);

async function translatedApiMessage(message: string): Promise<string> {
  const key = STAGE_API_MESSAGE_KEYS.get(message);
  if (!key) return message;
  const t = await getTranslations("server.pipeline.stageActions");
  return t(key as never);
}

function isNextControlFlowError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    typeof error.digest === "string" &&
    error.digest.startsWith("NEXT_")
  );
}

async function invalidInput(error: z.ZodError): Promise<ActionFailure> {
  const issue = error.issues[0];
  const field = issue?.path.join(".") || "input";
  const t = await getTranslations("server.pipeline.stageActions");
  return {
    success: false,
    error: t("invalidInput", { field, message: issue?.message ?? t("invalidValue") }),
  };
}

/**
 * Authorize, run the lifecycle operation and revalidate the pipeline pages.
 * Redirects and not-found signals from Next pass through untouched; every
 * other failure becomes a result, and unexpected ones are logged.
 */
async function runStageAction<T extends object>(
  action: string,
  jobId: string,
  permission: "jobs:edit" | "jobs:view",
  work: (scope: { workspaceId: string; jobId: string; actorUserId: string }) => Promise<T>,
): Promise<({ success: true } & T) | ActionFailure> {
  let context: Awaited<ReturnType<typeof requireJobPermission>>;
  try {
    context = await requireJobPermission(permission, jobId);
  } catch (error) {
    if (isNextControlFlowError(error)) throw error;
    if (error instanceof Error) {
      return { success: false, error: await translatedApiMessage(error.message) };
    }
    const t = await getTranslations("server.pipeline.stageActions");
    return { success: false, error: t("permissionDenied") };
  }

  try {
    const payload = await work({
      workspaceId: context.organization.id,
      jobId,
      actorUserId: context.user.id,
    });
    if (permission === "jobs:edit") {
      revalidatePath(`/dashboard/jobs/${jobId}`);
      revalidatePath("/dashboard/pipeline");
    }
    return { success: true, ...payload };
  } catch (error) {
    if (error instanceof ApiError) {
      return { success: false, error: await translatedApiMessage(error.message) };
    }
    if (isNextControlFlowError(error)) throw error;
    log.error({ err: error, action, jobId }, "stage action failed");
    const t = await getTranslations("server.pipeline.stageActions");
    return { success: false, error: t("updateFailed") };
  }
}

export async function listJobStagesAction(input: {
  jobId: string;
  includeArchived?: boolean;
}) {
  const parsed = listInputSchema.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);
  return runStageAction(
    "listJobStages",
    parsed.data.jobId,
    "jobs:view",
    async (scope) => ({
      stages: await listJobStages({
        workspaceId: scope.workspaceId,
        jobId: scope.jobId,
        includeArchived: parsed.data.includeArchived ?? false,
      }),
    }),
  );
}

export async function createJobStageAction(input: {
  jobId: string;
  name: string;
  color?: string | null;
  kind?: z.infer<typeof jobStageCreateSchema>["kind"];
  position?: number;
}) {
  const parsed = createInputSchema.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);
  const values = parsed.data;
  return runStageAction("createJobStage", values.jobId, "jobs:edit", async (scope) => ({
    stage: await createStage({
      ...scope,
      name: values.name,
      color: values.color,
      kind: values.kind,
      position: values.position,
    }),
  }));
}

export async function updateJobStageAction(input: {
  jobId: string;
  stageId: string;
  name?: string;
  color?: string | null;
  kind?: z.infer<typeof jobStageUpdateSchema>["kind"];
} & StageSettingPatch) {
  const parsed = updateInputSchema.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);
  const values = parsed.data;
  return runStageAction("updateJobStage", values.jobId, "jobs:edit", async (scope) => {
    const settings = stageSettingPatch(values);
    const stage = await updateStage({
      ...scope,
      stageId: values.stageId,
      patch: { name: values.name, color: values.color, kind: values.kind, ...settings },
    });
    const rule = settings.emailMode;
    if (rule && rule.from !== rule.to) {
      await logAuditEvent({
        workspaceId: scope.workspaceId,
        actorId: scope.actorUserId,
        action: "job.stage_email_rule_updated",
        resourceType: "job_stage",
        resourceId: values.stageId,
        severity: "info",
        metadata: { jobId: scope.jobId, from: rule.from ?? "inherit", to: rule.to ?? "inherit" },
      });
    }
    const told = settings.teamNotice;
    if (told && !sameTeamNotice(told.from, told.to)) {
      await logAuditEvent({
        workspaceId: scope.workspaceId,
        actorId: scope.actorUserId,
        action: "job.stage_team_notice_updated",
        resourceType: "job_stage",
        resourceId: values.stageId,
        severity: "info",
        metadata: { jobId: scope.jobId, ...teamNoticeAudit(told.to) },
      });
    }
    return { stage };
  });
}

export async function reorderJobStagesAction(input: {
  jobId: string;
  stageIds: string[];
}) {
  const parsed = reorderInputSchema.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);
  const values = parsed.data;
  return runStageAction("reorderJobStages", values.jobId, "jobs:edit", async (scope) => ({
    stages: await reorderStages({ ...scope, orderedStageIds: values.stageIds }),
  }));
}

export async function archiveJobStageAction(input: {
  jobId: string;
  stageId: string;
  mergeIntoStageId?: string | null;
}) {
  const parsed = archiveInputSchema.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);
  const values = parsed.data;
  return runStageAction("archiveJobStage", values.jobId, "jobs:edit", async (scope) => {
    const result = await archiveStage({
      ...scope,
      stageId: values.stageId,
      mergeIntoStageId: values.mergeIntoStageId ?? null,
    });
    return { stage: result.stage, movedApplications: result.movedApplications };
  });
}

export async function deleteJobStageAction(input: { jobId: string; stageId: string }) {
  const parsed = deleteInputSchema.safeParse(input);
  if (!parsed.success) return invalidInput(parsed.error);
  const values = parsed.data;
  return runStageAction("deleteJobStage", values.jobId, "jobs:edit", async (scope) => {
    await deleteStage({ ...scope, stageId: values.stageId });
    return {};
  });
}
