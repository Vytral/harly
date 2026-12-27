import "server-only";

import { and, asc, eq, isNull } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { revalidatePath } from "next/cache";

import {
  applicationQuestions,
  documentRequirements,
  interviewKits,
  jobStages,
  jobs,
  type Job,
} from "@harly/db";

import { copyCriteriaAsDraft } from "@/features/evaluations/criteria";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";

import { createJob, getDashboardJob, type CreateJobOptions } from "./data";
import { COPIED_JOB_COLUMNS, COPIED_STAGE_COLUMNS } from "./duplicate-coverage";
import { jobToFormValues } from "./form-values";
import type { JobLifecycleSource } from "./lifecycle";
import { checkJobCreateScope, type JobCreateScopeResult } from "./status";

export type DuplicateJobResult =
  | { ok: true; job: Job }
  | { ok: false; code: "jobNotFound" }
  | Extract<JobCreateScopeResult, { ok: false }>;

type Tx = Parameters<NonNullable<CreateJobOptions["setup"]>>[0];

function pick<T, K extends keyof T>(row: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((key) => [key, row[key]])) as Pick<T, K>;
}

/** A row's values without the ones the new row gets on its own. */
function valuesOf<T extends { id: string }>(row: T): Omit<T, "id" | "createdAt" | "updatedAt"> {
  const values: Record<string, unknown> = { ...row };
  delete values.id;
  delete values.createdAt;
  delete values.updatedAt;
  return values as Omit<T, "id" | "createdAt" | "updatedAt">;
}

/** Everything that belongs to the job, with new ids. */
async function copyJobSetup(
  tx: Tx,
  input: { source: Job; job: Job; userId: string },
): Promise<void> {
  const { source, job, userId } = input;
  const workspaceId = job.workspaceId;
  const of = (table: { workspaceId: AnyPgColumn; jobId: AnyPgColumn }) =>
    and(eq(table.workspaceId, workspaceId), eq(table.jobId, source.id));

  await tx.update(jobs).set(pick(source, COPIED_JOB_COLUMNS)).where(eq(jobs.id, job.id));

  // The new job starts with default stages and questions: replaced by the original's.
  await tx.delete(jobStages).where(eq(jobStages.jobId, job.id));
  const stages = await tx
    .select()
    .from(jobStages)
    .where(and(of(jobStages), isNull(jobStages.archivedAt)))
    .orderBy(asc(jobStages.order));
  const stageIds = new Map<string, string>();
  for (const stage of stages) {
    const notice = stage.teamNotice;
    const [copy] = await tx
      .insert(jobStages)
      .values({
        ...pick(stage, COPIED_STAGE_COLUMNS),
        jobId: job.id,
        // Named teammates belong to the original's hiring team.
        teamNotice: notice ? { owner: notice.owner, team: notice.team } : null,
      })
      .returning({ id: jobStages.id });
    stageIds.set(stage.id, copy!.id);
  }
  /** Rows tied to a retired stage stay behind with it. */
  const onCopiedStage = <T extends { stageId: string | null }>(row: T) =>
    !row.stageId || stageIds.has(row.stageId);
  const movedTo = (stageId: string | null) => (stageId ? stageIds.get(stageId)! : null);

  await tx.delete(applicationQuestions).where(eq(applicationQuestions.jobId, job.id));
  const questions = await tx.select().from(applicationQuestions).where(of(applicationQuestions));
  if (questions.length > 0) {
    await tx.insert(applicationQuestions).values(
      questions.map((row) => ({ ...valuesOf(row), jobId: job.id })),
    );
  }

  const requirements = (await tx.select().from(documentRequirements).where(of(documentRequirements))).filter(
    onCopiedStage,
  );
  if (requirements.length > 0) {
    await tx.insert(documentRequirements).values(
      requirements.map((row) => ({
        ...valuesOf(row),
        jobId: job.id,
        stageId: movedTo(row.stageId),
      })),
    );
  }

  const kits = (await tx.select().from(interviewKits).where(of(interviewKits))).filter(onCopiedStage);
  if (kits.length > 0) {
    await tx.insert(interviewKits).values(
      kits.map((row) => ({
        ...valuesOf(row),
        jobId: job.id,
        stageId: movedTo(row.stageId),
        updatedById: userId,
      })),
    );
  }

  await copyCriteriaAsDraft(tx, { workspaceId, sourceJobId: source.id, jobId: job.id, userId });
}

/**
 * Copy a job into a new DRAFT: its content and settings, pipeline stages and
 * their rules, application questions, document requirements, interview kits
 * and evaluation criteria (as an unpublished draft). People, links, history and
 * publication stay with the original; `duplicate-coverage.ts` lists it all. One
 * transaction, so a half copy never exists. One implementation for the
 * dashboard and MCP.
 */
export async function duplicateJob(input: {
  jobId: string;
  title?: string;
  source: JobLifecycleSource;
}): Promise<DuplicateJobResult> {
  const context = await requirePermission("jobs:create");
  await requirePermission("jobs:view");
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

  const job = await createJob(values, {
    source: input.source,
    setup: (tx, created) => copyJobSetup(tx, { source: source.job, job: created, userId: context.user.id }),
  });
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
  revalidatePath("/dashboard/jobs");
  return { ok: true, job };
}
