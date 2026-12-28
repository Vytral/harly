import "server-only";

import { and, asc, eq, isNull } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { db, effectiveStageKind, jobs, jobStages, type StageKind, type StageTeamNotice } from "@harly/db";

import { updateStage } from "@/features/pipeline/stage-lifecycle";
import { logAuditEvent } from "@/lib/audit-log";

import { normaliseTeamNotice, sameTeamNotice, teamNoticeAudit } from "./team-notice";

/**
 * A job's team rules as REST and MCP read and write them. Callers authorize
 * (`jobs:view` to read, `jobs:edit` to write, and the job in scope).
 */

export type JobTeamNotices = {
  jobId: string;
  stages: Array<{
    stageId: string;
    name: string;
    kind: StageKind;
    /** Null: nobody is told beyond those who hear of every move. */
    teamNotice: StageTeamNotice | null;
  }>;
};

export async function getJobTeamNotices(
  workspaceId: string,
  jobId: string,
): Promise<JobTeamNotices> {
  const [job] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.id, jobId), isNull(jobs.deletedAt)))
    .limit(1);
  if (!job) throw ApiError.notFound("Job not found.");
  const stages = await db
    .select()
    .from(jobStages)
    .where(
      and(
        eq(jobStages.workspaceId, workspaceId),
        eq(jobStages.jobId, jobId),
        isNull(jobStages.archivedAt),
      ),
    )
    .orderBy(asc(jobStages.order));
  return {
    jobId,
    stages: stages.map((stage) => ({
      stageId: stage.id,
      name: stage.name,
      kind: effectiveStageKind(stage),
      teamNotice: normaliseTeamNotice(stage.teamNotice),
    })),
  };
}

/** Replaces the stage's rule; null, or nobody chosen, clears it. */
export async function setStageTeamNotice(input: {
  workspaceId: string;
  jobId: string;
  stageId: string;
  teamNotice: StageTeamNotice | null;
  actorUserId: string;
  surface: "api" | "mcp";
}): Promise<JobTeamNotices> {
  const current = await getJobTeamNotices(input.workspaceId, input.jobId);
  const stage = current.stages.find((row) => row.stageId === input.stageId);
  if (!stage) throw ApiError.notFound("Stage not found.");
  const next = normaliseTeamNotice(input.teamNotice);
  if (sameTeamNotice(stage.teamNotice, next)) return current;
  await updateStage({
    workspaceId: input.workspaceId,
    jobId: input.jobId,
    stageId: input.stageId,
    actorUserId: input.actorUserId,
    patch: { teamNotice: { from: stage.teamNotice, to: next } },
  });
  await logAuditEvent({
    workspaceId: input.workspaceId,
    actorId: input.actorUserId,
    action: "job.stage_team_notice_updated",
    resourceType: "job_stage",
    resourceId: input.stageId,
    severity: "info",
    metadata: { jobId: input.jobId, surface: input.surface, ...teamNoticeAudit(next) },
  });
  return getJobTeamNotices(input.workspaceId, input.jobId);
}
