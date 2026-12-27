import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import { applications, db, interviewTemplates, jobs, jobStages } from "@harly/db";

import { jobInScopeSql, resolveActorAccess } from "@/features/workspaces/actor-access";
import { actorHasPermission } from "@/features/search/scope";
import { isUuid } from "@/lib/is-uuid";
import { logAuditEvent } from "@/lib/audit-log";

import { authorizeScheduling, SchedulingError, type SchedulingContext } from "./access";

/**
 * Which interview type is offered first: the application's current stage, then
 * its job, then none. It only preselects; anyone can choose another.
 */

export async function defaultTemplateFor(
  ctx: SchedulingContext,
  applicationId: string,
): Promise<string | null> {
  const actor = await authorizeScheduling(ctx);
  if (!isUuid(applicationId)) return null;
  const [row] = await db
    .select({ stage: jobStages.interviewTemplateId, job: jobs.interviewTemplateId })
    .from(applications)
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .leftJoin(jobStages, eq(jobStages.id, applications.currentStageId))
    .where(
      and(
        eq(applications.workspaceId, ctx.workspaceId),
        eq(applications.id, applicationId),
        jobInScopeSql(actor, applications.jobId),
      ),
    );
  return row?.stage ?? row?.job ?? null;
}

/** An active type of this workspace, so a default can never point elsewhere. */
export async function isWorkspaceTemplate(
  database: Pick<typeof db, "select">,
  workspaceId: string,
  templateId: string,
): Promise<boolean> {
  const [row] = isUuid(templateId)
    ? await database
        .select({ id: interviewTemplates.id })
        .from(interviewTemplates)
        .where(
          and(
            eq(interviewTemplates.workspaceId, workspaceId),
            eq(interviewTemplates.id, templateId),
            isNull(interviewTemplates.archivedAt),
          ),
        )
    : [];
  return Boolean(row);
}

async function jobForDefaults(ctx: SchedulingContext, jobId: string) {
  const actor = await resolveActorAccess(ctx.workspaceId, ctx.actorUserId);
  if (!actor || !actorHasPermission(actor, "jobs:edit")) throw new SchedulingError("forbidden");
  const [job] = isUuid(jobId)
    ? await db
        .select({ templateId: jobs.interviewTemplateId })
        .from(jobs)
        .where(
          and(
            eq(jobs.workspaceId, ctx.workspaceId),
            eq(jobs.id, jobId),
            isNull(jobs.deletedAt),
            jobInScopeSql(actor, jobs.id),
          ),
        )
    : [];
  if (!job) throw new SchedulingError("not_found");
  return job;
}

/** What the stage editor needs: the types to offer and the job's own default. */
export async function getJobInterviewType(ctx: SchedulingContext, jobId: string) {
  const job = await jobForDefaults(ctx, jobId);
  const templates = await db
    .select({ id: interviewTemplates.id, name: interviewTemplates.name })
    .from(interviewTemplates)
    .where(and(eq(interviewTemplates.workspaceId, ctx.workspaceId), isNull(interviewTemplates.archivedAt)))
    .orderBy(interviewTemplates.name);
  return { templateId: job.templateId, templates };
}

export async function setJobInterviewType(
  ctx: SchedulingContext,
  jobId: string,
  templateId: string | null,
): Promise<void> {
  await jobForDefaults(ctx, jobId);
  if (templateId !== null && !(await isWorkspaceTemplate(db, ctx.workspaceId, templateId))) {
    throw new SchedulingError("not_found");
  }
  await db
    .update(jobs)
    .set({ interviewTemplateId: templateId, updatedAt: new Date() })
    .where(and(eq(jobs.workspaceId, ctx.workspaceId), eq(jobs.id, jobId)));
  await logAuditEvent({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorUserId,
    action: "job.interview_type_updated",
    resourceType: "job",
    resourceId: jobId,
    severity: "info",
  });
}
