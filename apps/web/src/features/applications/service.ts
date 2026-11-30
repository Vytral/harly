import "server-only";

import { and, desc, eq, exists, getTableColumns, isNull, lt, or, sql } from "drizzle-orm";

import { ApiError, type Cursor } from "@harly/api";
import {
  db,
  applications,
  applicationStageHistory,
  candidates,
  jobs,
  type Application,
} from "@harly/db";
import { resolveEntryStage } from "@/features/pipeline/stage-resolver";
import {
  DEFAULT_REJECTION_REASON_CODE,
  TransitionError,
  transitionApplications,
  type ApplicationTransition,
  type RejectionInput,
  type TransitionActor,
} from "@/features/applications/transitions";
import { ConcurrencyConflictError } from "@/lib/concurrent";

import { publicJobVisibilityConditions } from "@/features/jobs/visibility";
import { emitWebhookEvent } from "@/server/webhooks/emit";
import {
  persistDomainEvent,
  publishPersistedDomainEvents,
} from "@/server/events/emit";
import { serializeApplication } from "./application-events";

/** Workspace-scoped application service for the REST API. */
export { serializeApplication };

function cursorWhere(cursor: Cursor | null) {
  if (!cursor) return undefined;
  const createdAt = new Date(cursor.createdAt);
  return or(
    lt(applications.createdAt, createdAt),
    and(eq(applications.createdAt, createdAt), lt(applications.id, cursor.id)),
  );
}

export async function listApplicationsForApi(input: {
  workspaceId: string;
  jobId?: string;
  status?: Application["status"];
  cursor: Cursor | null;
  limit: number;
}): Promise<Application[]> {
  return db
    .select()
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, input.workspaceId),
        exists(
          db
            .select({ id: jobs.id })
            .from(jobs)
            .where(
              and(
                eq(jobs.id, applications.jobId),
                eq(jobs.workspaceId, input.workspaceId),
                isNull(jobs.deletedAt),
              ),
            ),
        ),
        exists(
          db
            .select({ id: candidates.id })
            .from(candidates)
            .where(
              and(
                eq(candidates.id, applications.candidateId),
                eq(candidates.workspaceId, input.workspaceId),
                isNull(candidates.deletedAt),
              ),
            ),
        ),
        input.jobId ? eq(applications.jobId, input.jobId) : undefined,
        input.status ? eq(applications.status, input.status) : undefined,
        cursorWhere(input.cursor),
      ),
    )
    .orderBy(desc(applications.createdAt), desc(applications.id))
    .limit(input.limit + 1);
}

export async function getApplicationForApi(input: {
  workspaceId: string;
  applicationId: string;
  database?: typeof db;
}): Promise<Application & { updatedAtVersion: string }> {
  const database = input.database ?? db;
  const [application] = await database
    .select({
      ...getTableColumns(applications),
      updatedAtVersion: sql<string>`${applications.updatedAt}::text`,
    })
    .from(applications)
    .where(
      and(
        eq(applications.id, input.applicationId),
        eq(applications.workspaceId, input.workspaceId),
        exists(
          database
            .select({ id: jobs.id })
            .from(jobs)
            .where(
              and(
                eq(jobs.id, applications.jobId),
                eq(jobs.workspaceId, input.workspaceId),
                isNull(jobs.deletedAt),
              ),
            ),
        ),
        exists(
          database
            .select({ id: candidates.id })
            .from(candidates)
            .where(
              and(
                eq(candidates.id, applications.candidateId),
                eq(candidates.workspaceId, input.workspaceId),
                isNull(candidates.deletedAt),
              ),
            ),
        ),
      ),
    )
    .limit(1);
  if (!application) throw ApiError.notFound("Application not found.");
  return application;
}

export async function createApplicationForApi(input: {
  workspaceId: string;
  jobId: string;
  candidateId: string;
  source?: string;
  /** Publishable keys may only apply to jobs that are public (open, published). */
  requirePublicJob?: boolean;
}): Promise<Application> {
  const { workspaceId, jobId, candidateId } = input;

  const { application, event } = await db.transaction(async (tx) => {
    // KEY SHARE conflicts with the FOR UPDATE that every stage change takes, so
    // the entry stage read below cannot race a concurrent kind change.
    const [job] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.id, jobId),
          eq(jobs.workspaceId, workspaceId),
          isNull(jobs.deletedAt),
          input.requirePublicJob ? publicJobVisibilityConditions() : undefined,
        ),
      )
      .for("key share")
      .limit(1);
    if (!job) throw ApiError.notFound("Job not found.");

    const [candidate] = await tx
      .select({ id: candidates.id })
      .from(candidates)
      .where(
        and(
          eq(candidates.id, candidateId),
          eq(candidates.workspaceId, workspaceId),
          isNull(candidates.deletedAt),
        ),
      )
      .limit(1);
    if (!candidate) throw ApiError.notFound("Candidate not found.");

    const firstStage = await resolveEntryStage(tx, { workspaceId, jobId });
    if (!firstStage) {
      throw ApiError.unprocessable(
        "This job has no open pipeline stage to receive applications.",
      );
    }

    // Serialise writes entering one stage. Besides preserving pipeline order,
    // this makes the duplicate read below safe under concurrent API requests.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${workspaceId} || ':' || ${firstStage.id}))`,
    );

    const [duplicate] = await tx
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.candidateId, candidateId),
          eq(applications.jobId, jobId),
        ),
      )
      .limit(1);
    if (duplicate) {
      throw ApiError.conflict(
        "This candidate has already applied to this job.",
      );
    }

    const [nextOrder] = await tx
      .select({
        value: sql<number>`coalesce(max(${applications.pipelineOrder}), 0) + 1`,
      })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.currentStageId, firstStage.id),
        ),
      );

    const [created] = await tx
      .insert(applications)
      .values({
        workspaceId,
        candidateId,
        jobId,
        currentStageId: firstStage.id,
        pipelineOrder: nextOrder?.value ?? 1,
        source: input.source ?? "api",
        status: "active",
        appliedAt: new Date(),
      })
      .returning();

    await tx.insert(applicationStageHistory).values({
      workspaceId,
      applicationId: created.id,
      fromStageId: null,
      toStageId: firstStage.id,
      movedById: null,
    });

    return {
      application: created,
      event: await persistDomainEvent(tx, {
        name: "application.created",
        workspaceId,
        aggregateType: "application",
        aggregateId: created.id,
        payload: { application: serializeApplication(created) },
      }),
    };
  });

  await publishPersistedDomainEvents([event]);
  await emitWebhookEvent(workspaceId, "application.created", {
    application: serializeApplication(application),
    eventId: event.eventId,
  }, { skipDomainEvent: true, eventId: event.eventId });
  return application;
}

export type BulkApplicationItem =
  | {
      candidateId: string;
      outcome: "created";
      application: Application;
    }
  | {
      candidateId: string;
      outcome: "conflict" | "failed";
      error: { code: string; message: string };
    };

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

async function createBulkItem(input: {
  workspaceId: string;
  jobId: string;
  candidateId: string;
  source?: string;
}): Promise<BulkApplicationItem> {
  try {
    const application = await createApplicationForApi(input);
    return { candidateId: input.candidateId, outcome: "created", application };
  } catch (error) {
    if (error instanceof ApiError) {
      return {
        candidateId: input.candidateId,
        outcome: error.code === "conflict" ? "conflict" : "failed",
        error: { code: error.code, message: error.message },
      };
    }
    if (isUniqueViolation(error)) {
      return {
        candidateId: input.candidateId,
        outcome: "conflict",
        error: {
          code: "conflict",
          message: "This candidate has already applied to this job.",
        },
      };
    }
    console.error("[api] bulk application item failed", error);
    return {
      candidateId: input.candidateId,
      outcome: "failed",
      error: { code: "internal", message: "Could not create application." },
    };
  }
}

/**
 * Create up to 100 applications with independent transactions. A bad or
 * duplicate candidate never rolls back successful siblings; result order
 * exactly matches `candidateIds`.
 */
export async function createApplicationsBulkForApi(input: {
  workspaceId: string;
  jobId: string;
  candidateIds: string[];
  source?: string;
}): Promise<BulkApplicationItem[]> {
  // Creation assigns a pipeline order from the current stage maximum. Keep a
  // bulk request serial so its own items never race for that value.
  const results: BulkApplicationItem[] = [];
  for (const candidateId of input.candidateIds) {
    results.push(
      await createBulkItem({
        workspaceId: input.workspaceId,
        jobId: input.jobId,
        candidateId,
        source: input.source,
      }),
    );
  }

  return results;
}

function mapTransitionError(error: unknown): never {
  if (error instanceof ConcurrencyConflictError) {
    throw ApiError.conflict("Application changed; retry request.");
  }
  if (error instanceof TransitionError) {
    switch (error.code) {
      case "notFound":
        throw ApiError.notFound("Application not found.");
      case "permissionDenied":
        throw ApiError.forbidden(error.message);
      case "offerSigningRevocationFailed":
        throw ApiError.conflict(error.message);
      default:
        throw ApiError.unprocessable(error.message);
    }
  }
  throw error;
}

/** Optional rejection body of the REST API; every field has a default. */
export type ApiRejectionInput = {
  reasonCode?: string;
  note?: string;
  sendEmail?: boolean;
  templateId?: string | null;
};

function rejectionDecision(
  input: ApiRejectionInput | undefined,
  defaultSendEmail: boolean,
): RejectionInput {
  return {
    reasonCode: input?.reasonCode ?? DEFAULT_REJECTION_REASON_CODE,
    note: input?.note || undefined,
    sendEmail: input?.sendEmail ?? defaultSendEmail,
    ...(input?.templateId !== undefined ? { templateId: input.templateId } : {}),
  };
}

type ApiTransitionInput = {
  workspaceId: string;
  applicationId: string;
  actor: TransitionActor;
  automationRunId?: string;
  retryOnConflict?: boolean;
  database?: typeof db;
};

async function runApiTransition(
  input: ApiTransitionInput,
  transition: ApplicationTransition,
): Promise<Application> {
  try {
    const result = await transitionApplications({
      workspaceId: input.workspaceId,
      actor: input.actor,
      applicationIds: [input.applicationId],
      transition,
      automationRunId: input.automationRunId,
      retryOnConflict: input.retryOnConflict,
      database: input.database,
    });
    return result.applications[0]!.application;
  } catch (error) {
    return mapTransitionError(error);
  }
}

/**
 * REST / automation stage move. A destination of kind rejected or hired is
 * routed through the reject / hire transition, so it needs that permission and
 * carries the same side effects. `rejection` applies to a rejected stage; the
 * default is reason "other" with no candidate email (a move never emailed a
 * rejection before; pass `sendEmail: true` to opt in).
 */
export function moveApplicationStageForApi(
  input: ApiTransitionInput & {
    toStageId: string;
    rejection?: ApiRejectionInput;
  },
): Promise<Application> {
  return runApiTransition(input, {
    kind: "move",
    toStageId: input.toStageId,
    terminalDestination: "route",
    rejection: rejectionDecision(input.rejection, false),
  });
}

export function hireApplicationForApi(
  input: ApiTransitionInput,
): Promise<Application> {
  return runApiTransition(input, { kind: "hire" });
}

/**
 * REST / automation reject. Without `rejection` it records reason "other" and
 * emails the candidate, the behavior before a body existed.
 */
export function rejectApplicationForApi(
  input: ApiTransitionInput & { rejection?: ApiRejectionInput },
): Promise<Application> {
  return runApiTransition(input, {
    kind: "reject",
    rejection: rejectionDecision(input.rejection, true),
  });
}

/**
 * Withdraw or reactivate from a workflow. Reactivation does not email the
 * candidate unless `sendEmail` is true, so it can undo a mistaken rejection.
 */
export function setApplicationStatusForWorkflow(
  input: ApiTransitionInput & {
    status: "active" | "withdrawn";
    sendEmail?: boolean;
  },
): Promise<Application> {
  return runApiTransition(
    input,
    input.status === "withdrawn"
      ? { kind: "withdraw" }
      : { kind: "reactivate", sendEmail: input.sendEmail ?? false },
  );
}
