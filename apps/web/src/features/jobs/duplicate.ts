import "server-only";

import { revalidatePath } from "next/cache";

import type { Job } from "@harly/db";

import { setJobStageEmailRule } from "@/features/comms/email-rules";
import { copyPublishedCriteriaAsDraft } from "@/features/evaluations/criteria";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";

import { createJob, getDashboardJob } from "./data";
import { jobToFormValues } from "./form-values";
import type { JobLifecycleSource } from "./lifecycle";
import { checkJobCreateScope, type JobCreateScopeResult } from "./status";

export type DuplicateJobResult =
  | { ok: true; job: Job }
  | { ok: false; code: "jobNotFound" }
  | Extract<JobCreateScopeResult, { ok: false }>;

/**
 * Copy a job's content (title suffixed "(copy)", description, sections, salary,
 * location, keywords, application form) into a new DRAFT. Candidates, custom
 * stages, the hiring team and the closing date are not copied: the copy gets
 * the default stages and the caller as recruiter. Published scoring criteria
 * arrive as an unpublished draft. One implementation for the
 * dashboard and MCP.
 */
export async function duplicateJob(input: {
  jobId: string;
  title?: string;
  source: JobLifecycleSource;
}): Promise<DuplicateJobResult> {
  const context = await requirePermission("jobs:create");
  const source = await getDashboardJob(input.jobId);
  if (!source) return { ok: false, code: "jobNotFound" };

  const values = {
    ...jobToFormValues(source.job),
    title: input.title?.trim() || `${source.job.title} (copy)`.slice(0, 200),
    slug: undefined,
    validThrough: undefined,
  };
  const scope = await checkJobCreateScope(values.department);
  if (!scope.ok) return scope;

  const job = await createJob(values, { source: input.source });
  // The job's own stage-email rule travels with it: a copy of a job that never
  // emails must not start emailing.
  if (source.job.stageEmailMode) {
    await setJobStageEmailRule({
      workspaceId: context.organization.id,
      jobId: job.id,
      from: null,
      to: source.job.stageEmailMode,
    });
  }
  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "job.created",
    resourceType: "job",
    resourceId: job.id,
    severity: "info",
    metadata: {
      title: job.title,
      slug: job.slug,
      source: input.source,
      duplicatedFrom: source.job.id,
    },
  });
  await copyPublishedCriteriaAsDraft({
    workspaceId: context.organization.id,
    sourceJobId: source.job.id,
    jobId: job.id,
    userId: context.user.id,
  });
  revalidatePath("/dashboard/jobs");
  return { ok: true, job };
}
