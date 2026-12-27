import "server-only";

import { and, desc, eq, getTableColumns, isNull, lt, or } from "drizzle-orm";

import { ApiError, type Cursor } from "@harly/api";
import { jobSalaryIssues } from "@harly/validators";
import {
  db,
  defaultStageRows,
  jobHiringTeam,
  jobs,
  jobStages,
  type Job,
} from "@harly/db";

import { publicJobVisibilityConditions } from "./data";
import { generateUniqueJobSlug } from "./slug";
import {
  applyJobStatusChange,
  changeJobStatus,
  recordJobUpdated,
  trashJobSafely,
  type JobStatusFailureCode,
} from "./lifecycle";
import { getPublishBlockers, publishBlockerMessage, type JobStatus } from "./validation";
import { jobScopeSql } from "@/features/search/scope";
import { type ActorAccess } from "@/features/workspaces/actor-access";
import {
  updatedKey,
  updatedSinceOrder,
  updatedSinceWhere,
  type UpdatedSince,
} from "@/server/api/updated-since";

/**
 * Workspace-scoped job service consumed by the REST API. Session-free: every
 * function takes an explicit `workspaceId` (resolved from the API key) so the
 * same logic is reusable outside a user session.
 */

export type JobApiInput = {
  title: string;
  description: string;
  slug?: string;
  department?: string | null;
  location?: string | null;
  employmentType: Job["employmentType"];
  workplaceType: Job["workplaceType"];
  experienceLevel?: string | null;
  status?: JobStatus;
  requirements?: string | null;
  benefits?: string | null;
  keywords?: string[];
  salaryMin?: number | null;
  salaryMax?: number | null;
  currency?: string | null;
  salaryPeriod?: string | null;
  openings?: number;
};

export {
  serializeJob,
  serializeJobForKey,
  serializeJobForPublishableKey,
  serializePublicJob,
} from "./serialize";

/** Cursor predicate for (createdAt desc, id desc) keyset pagination. */
function cursorWhere(cursor: Cursor | null) {
  if (!cursor) return undefined;
  const createdAt = new Date(cursor.createdAt);
  return or(
    lt(jobs.createdAt, createdAt),
    and(eq(jobs.createdAt, createdAt), lt(jobs.id, cursor.id)),
  );
}

export async function listJobsForApi(input: {
  workspaceId: string;
  /** The member the key acts as; records outside their role scope are left out. */
  viewer: ActorAccess;
  /** Publishable keys only see jobs that are public on the career page. */
  publicOnly?: boolean;
  status?: JobStatus;
  /** Switches to (updated_at, id) ascending; `cursor` is then ignored. */
  updatedSince?: UpdatedSince;
  cursor: Cursor | null;
  limit: number;
}): Promise<Array<Job & { updatedKey?: string }>> {
  const sync = input.updatedSince;
  return db
    .select({
      ...getTableColumns(jobs),
      ...(sync ? { updatedKey: updatedKey(jobs.updatedAt) } : {}),
    })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, input.workspaceId),
        isNull(jobs.deletedAt),
        jobScopeSql(input.viewer),
        input.publicOnly ? publicJobVisibilityConditions() : undefined,
        input.status ? eq(jobs.status, input.status) : undefined,
        sync
          ? updatedSinceWhere(sync, jobs.updatedAt, jobs.id)
          : cursorWhere(input.cursor),
      ),
    )
    .orderBy(
      ...(sync
        ? updatedSinceOrder(jobs.updatedAt, jobs.id)
        : [desc(jobs.createdAt), desc(jobs.id)]),
    )
    .limit(input.limit + 1);
}

export async function getJobForApi(input: {
  workspaceId: string;
  jobId: string;
  /** Publishable keys only see jobs that are public on the career page. */
  publicOnly?: boolean;
}): Promise<Job> {
  const [job] = await db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.id, input.jobId),
        eq(jobs.workspaceId, input.workspaceId),
        isNull(jobs.deletedAt),
        input.publicOnly ? publicJobVisibilityConditions() : undefined,
      ),
    )
    .limit(1);
  if (!job) throw ApiError.notFound("Job not found.");
  return job;
}

/** A refused status change, as the API error clients already know. */
function statusFailureToApiError(code: JobStatusFailureCode): ApiError {
  if (code === "jobNotFound") return ApiError.notFound("Job not found.");
  if (code === "pendingApproval") {
    return ApiError.conflict("Job has a pending approval request.");
  }
  return ApiError.unprocessable(publishBlockerMessage(code));
}

export async function createJobForApi(input: {
  workspaceId: string;
  actorUserId: string;
  values: JobApiInput;
}): Promise<Job> {
  const { workspaceId, actorUserId, values } = input;
  const slug = await generateUniqueJobSlug(
    workspaceId,
    values.slug ?? values.title,
  );
  const status: JobStatus = values.status ?? "draft";
  if (status === "open") {
    const blockers = getPublishBlockers(values);
    if (blockers.length) throw ApiError.unprocessable(publishBlockerMessage(blockers[0]!));
  }

  const { job, effects } = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(jobs)
      .values({
        workspaceId,
        title: values.title,
        slug,
        description: values.description,
        department: values.department ?? null,
        location: values.location ?? null,
        employmentType: values.employmentType,
        workplaceType: values.workplaceType,
        experienceLevel: values.experienceLevel ?? null,
        requirements: values.requirements ?? null,
        benefits: values.benefits ?? null,
        keywords: values.keywords ?? [],
        salaryMin: values.salaryMin ?? null,
        salaryMax: values.salaryMax ?? null,
        currency: values.currency ?? null,
        salaryPeriod: values.salaryPeriod ?? null,
        openings: values.openings ?? 1,
        status: "draft",
        createdById: actorUserId,
      })
      .returning();

    await tx
      .insert(jobStages)
      .values(defaultStageRows({ workspaceId, jobId: created.id }));

    // API-created jobs should behave exactly like dashboard-created jobs:
    // the caller is the initial, accountable recruiter for the role.
    await tx.insert(jobHiringTeam).values({
      workspaceId,
      jobId: created.id,
      userId: actorUserId,
      role: "recruiter",
    });

    if (status === "draft") return { job: created, effects: null };
    const changed = await applyJobStatusChange(tx, {
      workspaceId,
      jobId: created.id,
      status,
      actor: { userId: actorUserId },
      source: "api",
    });
    if (!changed.ok) throw statusFailureToApiError(changed.code);
    return { job: changed.job, effects: changed.effects };
  });

  await effects?.publish();
  return job;
}

export async function updateJobForApi(input: {
  workspaceId: string;
  jobId: string;
  values: Partial<JobApiInput>;
}): Promise<Job> {
  const existing = await getJobForApi({
    workspaceId: input.workspaceId,
    jobId: input.jobId,
  });

  // A partial update can only be judged against the row it produces: sending
  // only `salaryMin` must still be checked against the stored maximum.
  const touchesSalary = (["salaryMin", "salaryMax", "currency", "salaryPeriod"] as const).some(
    (key) => input.values[key] !== undefined,
  );
  if (touchesSalary) {
    const [salaryIssue] = jobSalaryIssues({
      salaryMin: input.values.salaryMin === undefined ? existing.salaryMin : input.values.salaryMin,
      salaryMax: input.values.salaryMax === undefined ? existing.salaryMax : input.values.salaryMax,
      currency: input.values.currency === undefined ? existing.currency : input.values.currency,
      salaryPeriod: input.values.salaryPeriod === undefined ? existing.salaryPeriod : input.values.salaryPeriod,
    });
    if (salaryIssue) throw ApiError.unprocessable(salaryIssue.message);
  }

  const { status: requestedStatus, ...fields } = input.values;
  const nextStatus = requestedStatus ?? existing.status;
  const nextDescription = fields.description ?? existing.description;
  // An open job must stay publishable after an edit, not only when it opens.
  if (nextStatus === "open" && existing.status === "open") {
    const blockers = getPublishBlockers({
      description: nextDescription,
      contentSections: existing.contentSections,
    });
    if (blockers.length) throw ApiError.unprocessable(publishBlockerMessage(blockers[0]!));
  }
  const hasFieldChanges = Object.values(fields).some((value) => value !== undefined);

  const { updated, effects } = await db.transaction(async (tx) => {
    let current = existing;
    const pending: Array<Awaited<ReturnType<typeof recordJobUpdated>>> = [];

    if (hasFieldChanges) {
      const [next] = await tx
        .update(jobs)
        .set({
          title: fields.title ?? existing.title,
          description: nextDescription,
          department: fields.department === undefined ? existing.department : fields.department,
          location: fields.location === undefined ? existing.location : fields.location,
          employmentType: fields.employmentType ?? existing.employmentType,
          workplaceType: fields.workplaceType ?? existing.workplaceType,
          requirements: fields.requirements === undefined ? existing.requirements : fields.requirements,
          benefits: fields.benefits === undefined ? existing.benefits : fields.benefits,
          keywords: fields.keywords ?? (existing.keywords as string[]),
          salaryMin: fields.salaryMin === undefined ? existing.salaryMin : fields.salaryMin,
          salaryMax: fields.salaryMax === undefined ? existing.salaryMax : fields.salaryMax,
          currency: fields.currency === undefined ? existing.currency : fields.currency,
          salaryPeriod: fields.salaryPeriod === undefined ? existing.salaryPeriod : fields.salaryPeriod,
          openings: fields.openings ?? existing.openings,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(jobs.id, input.jobId),
            eq(jobs.workspaceId, input.workspaceId),
            isNull(jobs.deletedAt),
          ),
        )
        .returning();
      if (!next) throw ApiError.notFound("Job not found.");
      current = next;
      pending.push(await recordJobUpdated(tx, { job: next, actor: { userId: null }, source: "api" }));
    }

    if (nextStatus !== existing.status) {
      const changed = await applyJobStatusChange(tx, {
        workspaceId: input.workspaceId,
        jobId: input.jobId,
        status: nextStatus,
        actor: { userId: null },
        source: "api",
      });
      if (!changed.ok) throw statusFailureToApiError(changed.code);
      current = changed.job;
      if (changed.effects) pending.push(changed.effects);
    }
    return { updated: current, effects: pending };
  });

  for (const effect of effects) await effect.publish();
  return updated;
}

export async function setJobStatusForApi(input: {
  workspaceId: string;
  jobId: string;
  status: JobStatus;
}): Promise<Job> {
  const result = await changeJobStatus({
    workspaceId: input.workspaceId,
    jobId: input.jobId,
    status: input.status,
    actor: { userId: null },
    source: "api",
  });
  if (!result.ok) throw statusFailureToApiError(result.code);
  return result.job;
}

export async function deleteJobForApi(input: {
  workspaceId: string;
  jobId: string;
}): Promise<void> {
  const result = await trashJobSafely({
    workspaceId: input.workspaceId,
    jobId: input.jobId,
    actor: { userId: null },
    source: "api",
  });
  if (result.ok) return;
  if (result.code === "jobNotFound") throw ApiError.notFound("Job not found.");
  const { activeApplications, scheduledInterviews, openOffers } = result.impact;
  throw ApiError.conflict(
    `Job still has ${activeApplications} active application(s), ${scheduledInterviews} scheduled interview(s) and ${openOffers} open offer(s). Close the job and resolve them before deleting it.`,
  );
}
