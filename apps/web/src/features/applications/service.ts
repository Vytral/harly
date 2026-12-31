import "server-only";

import { effectiveStageKindSql, type StageKind } from "@harly/db/stage-kind";
import { and, asc, desc, eq, exists, getTableColumns, isNull, lt, ne, or, sql, gt, inArray } from "drizzle-orm";

import { ApiError, type Cursor } from "@harly/api";
import {
  db,
  applicationAnswers,
  applicationQuestions,
  applications,
  candidates,
  jobs,
  type Application,
  jobStages,
} from "@harly/db";
import {
  DEFAULT_REJECTION_REASON_CODE,
  TransitionError,
  transitionApplications,
  type AppliedTransition,
  type ApplicationTransition,
  type RejectionInput,
  type TransitionActor,
} from "@/features/applications/transitions";
import { ConcurrencyConflictError } from "@/lib/concurrent";
import {
  createApplication,
  type ApplicationChannel,
  type CreateApplicationFailureCode,
} from "@/features/applications/create-application";
import {
  actorCanAccess,
  jobInScopeSql,
  type ActorAccess,
} from "@/features/workspaces/actor-access";
import { serializeApplication } from "./application-events";
import {
  updatedKey,
  updatedSinceOrder,
  updatedSinceWhere,
  type UpdatedSince,
} from "@/server/api/updated-since";
import { createLogger } from "@/lib/logger";

const log = createLogger("applications");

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
  /** The member the key acts as; records outside their role scope are left out. */
  viewer: ActorAccess;
  jobId?: string;
  status?: Application["status"];
  stageId?: string;
  candidateId?: string;
  /** Of the current stage, whatever it is called. */
  stageKind?: StageKind[];
  /** Any of these owners; `none` is an application without one. */
  ownerId?: string[];
  appliedAfter?: Date;
  /** Switches to (updated_at, id) ascending; `cursor` is then ignored. */
  updatedSince?: UpdatedSince;
  cursor: Cursor | null;
  limit: number;
}): Promise<Array<Application & { updatedKey?: string }>> {
  const sync = input.updatedSince;
  return db
    .select({
      ...getTableColumns(applications),
      ...(sync ? { updatedKey: updatedKey(applications.updatedAt) } : {}),
    })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, input.workspaceId),
        jobInScopeSql(input.viewer, applications.jobId),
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
        input.stageId ? eq(applications.currentStageId, input.stageId) : undefined,
        input.candidateId
          ? eq(applications.candidateId, input.candidateId)
          : undefined,
        input.stageKind?.length
          ? exists(
              db
                .select({ id: jobStages.id })
                .from(jobStages)
                .where(
                  and(
                    eq(jobStages.id, applications.currentStageId),
                    eq(jobStages.workspaceId, input.workspaceId),
                    inArray(effectiveStageKindSql(jobStages), input.stageKind),
                  ),
                ),
            )
          : undefined,
        input.ownerId?.length
          ? or(
              input.ownerId.includes("none") ? isNull(applications.ownerId) : undefined,
              inArray(applications.ownerId, input.ownerId.filter((id) => id !== "none")),
            )
          : undefined,
        input.appliedAfter ? gt(applications.appliedAt, input.appliedAfter) : undefined,
        sync
          ? updatedSinceWhere(sync, applications.updatedAt, applications.id)
          : cursorWhere(input.cursor),
      ),
    )
    .orderBy(
      ...(sync
        ? updatedSinceOrder(applications.updatedAt, applications.id)
        : [desc(applications.createdAt), desc(applications.id)]),
    )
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

/**
 * What the candidate wrote on the application form. Self-identification is kept
 * in its own table and consent in the consent records; neither is read here, and
 * the answers to consent questions are left out.
 */
export async function getApplicationAnswersForApi(input: {
  workspaceId: string;
  applicationId: string;
}) {
  const application = await getApplicationForApi(input);
  const type = sql<string>`coalesce(${applicationAnswers.questionType}, ${applicationQuestions.type})`;
  const answers = await db
    .select({
      questionId: applicationAnswers.questionId,
      label: sql<string>`coalesce(${applicationAnswers.questionLabel}, ${applicationQuestions.label})`,
      type,
      answer: applicationAnswers.answer,
    })
    .from(applicationAnswers)
    .innerJoin(
      applicationQuestions,
      eq(applicationQuestions.id, applicationAnswers.questionId),
    )
    .where(
      and(
        eq(applicationAnswers.workspaceId, input.workspaceId),
        eq(applicationAnswers.applicationId, input.applicationId),
        ne(type, "consent"),
      ),
    )
    .orderBy(asc(applicationQuestions.order), asc(applicationAnswers.questionId));
  return {
    applicationId: application.id,
    coverLetter: application.coverLetter,
    answers,
  };
}

/** A refused application, as the API error clients already know. */
function applicationFailureToApiError(code: CreateApplicationFailureCode): ApiError {
  switch (code) {
    case "jobNotFound":
      return ApiError.notFound("Job not found.");
    case "candidateNotFound":
      return ApiError.notFound("Candidate not found.");
    case "jobNotOpen":
      return ApiError.unprocessable(
        "This job is not open for applications. Only published, unexpired jobs accept them.",
      );
    case "notAccepting":
      return ApiError.unprocessable(
        "This job has no open pipeline stage to receive applications.",
      );
    case "alreadyApplied":
      return ApiError.conflict("This candidate has already applied to this job.");
    case "candidateBeingCreated":
      return ApiError.conflict("This candidate is being created. Try again.");
    default:
      return ApiError.unprocessable("The application could not be created.");
  }
}

/**
 * Add an existing candidate to a job for a recruiter-side caller (REST API,
 * MCP, the talent pool, "add candidate"). The job must be open on every path.
 */
export async function createApplicationForApi(input: {
  workspaceId: string;
  jobId: string;
  candidateId: string;
  source?: string;
  channel?: Extract<ApplicationChannel, "api" | "mcp" | "pool" | "manual">;
  actorUserId?: string | null;
}): Promise<Application> {
  const outcome = await createApplication({
    workspaceId: input.workspaceId,
    jobId: input.jobId,
    channel: input.channel ?? "api",
    source: input.source,
    candidate: { kind: "existing", candidateId: input.candidateId },
    actorUserId: input.actorUserId ?? null,
  });
  if (!outcome.ok) throw applicationFailureToApiError(outcome.code);
  return outcome.application;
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
  viewer: ActorAccess;
  jobId: string;
  candidateId: string;
  source?: string;
}): Promise<BulkApplicationItem> {
  try {
    // A candidate the key's creator cannot open is reported like a missing one.
    if (!(await actorCanAccess(input.viewer, "candidate", input.candidateId))) {
      throw ApiError.notFound("Candidate not found.");
    }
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
    log.error({ error }, "bulk application item failed");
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
  /** The member the key acts as; candidates outside their role scope fail like missing ones. */
  viewer: ActorAccess;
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
        viewer: input.viewer,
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
      case "stage_emails_disabled":
        throw ApiError.unprocessable(error.message, { code: "stage_emails_disabled" });
      case "candidate_email_not_applicable":
        throw ApiError.unprocessable(error.message, { code: "candidate_email_not_applicable" });
      case "offerRequired":
        throw ApiError.unprocessable(error.message, { code: "offer_required" });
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
  emailDelayHours?: number;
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
    ...(input?.emailDelayHours !== undefined ? { emailDelayHours: input.emailDelayHours } : {}),
  };
}

type ApiTransitionInput = {
  workspaceId: string;
  applicationId: string;
  actor: TransitionActor;
  automationRunId?: string;
  retryOnConflict?: boolean;
  database?: typeof db;
  /** Who is calling; decides what a move without an email choice does. */
  surface?: "api" | "automation";
  /** What the committed change was, for an answer that describes it. */
  onApplied?: (applied: AppliedTransition) => void;
};

async function runApiTransition(
  input: ApiTransitionInput,
  transition: ApplicationTransition,
  options: { refuseUnsendable?: boolean; rejectionEmailAsked?: boolean } = {},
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
      source: { surface: input.surface ?? "api" },
      ...options,
    });
    input.onApplied?.(result.applications[0]!);
    return result.applications[0]!.application;
  } catch (error) {
    return mapTransitionError(error);
  }
}

export const CONFLICTING_EMAIL_CHOICE_MESSAGE =
  "`notifyCandidate` and `sendEmail` say different things, so nothing was changed. Send one of them.";

/** `notifyCandidate` and a rejection's `sendEmail` are one choice. */
function rejectionWithChoice(
  rejection: ApiRejectionInput | undefined,
  notifyCandidate: boolean | undefined,
): ApiRejectionInput | undefined {
  if (notifyCandidate === undefined) return rejection;
  if (rejection?.sendEmail !== undefined && rejection.sendEmail !== notifyCandidate) {
    throw ApiError.unprocessable(CONFLICTING_EMAIL_CHOICE_MESSAGE, {
      code: "candidate_email_conflict",
    });
  }
  return { ...rejection, sendEmail: notifyCandidate };
}

/**
 * Whether a request asked for the rejection email in so many words. A workflow
 * step never counts: its setting was saved before, maybe under another rule, and
 * the rejection must not fail for it.
 */
const asksForRejectionEmail = (input: {
  surface?: "api" | "automation";
  rejection?: ApiRejectionInput;
  notifyCandidate?: boolean;
}): boolean =>
  input.surface !== "automation" &&
  (input.notifyCandidate === true || input.rejection?.sendEmail === true);

/**
 * REST / automation stage move. A destination of kind rejected or hired is
 * routed through the reject / hire transition, so it needs that permission and
 * carries the same side effects. `rejection` applies to a rejected stage; the
 * default is reason "other" with no candidate email (a move never emailed a
 * rejection before; pass `sendEmail: true` to opt in). Without
 * `notifyCandidate` the workspace's stage-email rule decides the stage update.
 */
export function moveApplicationStageForApi(
  input: ApiTransitionInput & {
    toStageId: string;
    rejection?: ApiRejectionInput;
    /** For a hired destination without an accepted offer: why hire anyway. */
    withoutOfferReason?: string;
    /**
     * `true` is refused where stage emails are `never`, and for a destination
     * that hires or withdraws. For a rejected destination it is the rejection's
     * `sendEmail`.
     */
    notifyCandidate?: boolean;
  },
): Promise<Application> {
  return runApiTransition(
    input,
    {
      kind: "move",
      toStageId: input.toStageId,
      ...(input.notifyCandidate === undefined ? {} : { notifyCandidate: input.notifyCandidate }),
      terminalDestination: "route",
      rejection: rejectionDecision(
        rejectionWithChoice(input.rejection, input.notifyCandidate),
        false,
      ),
      ...(input.withoutOfferReason ? { withoutOfferReason: input.withoutOfferReason } : {}),
    },
    {
      refuseUnsendable: input.notifyCandidate === true,
      rejectionEmailAsked: asksForRejectionEmail(input),
    },
  );
}

/**
 * REST / automation hire. Needs an accepted offer on the application, or a
 * `withoutOfferReason` (recorded in the timeline and the `application.hired`
 * event); otherwise it fails with 422 `offer_required`.
 */
export function hireApplicationForApi(
  input: ApiTransitionInput & { withoutOfferReason?: string },
): Promise<Application> {
  return runApiTransition(input, {
    kind: "hire",
    ...(input.withoutOfferReason ? { withoutOfferReason: input.withoutOfferReason } : {}),
  });
}

/**
 * REST / automation reject. Without `rejection` it records reason "other" and
 * emails the candidate, the behavior before a body existed. Where the rule in
 * force is `never` it emails nobody, and asking for the email is refused.
 */
export function rejectApplicationForApi(
  input: ApiTransitionInput & { rejection?: ApiRejectionInput; notifyCandidate?: boolean },
): Promise<Application> {
  return runApiTransition(
    input,
    {
      kind: "reject",
      rejection: rejectionDecision(
        rejectionWithChoice(input.rejection, input.notifyCandidate),
        true,
      ),
    },
    { rejectionEmailAsked: asksForRejectionEmail(input) },
  );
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
    { ...input, surface: "automation" },
    input.status === "withdrawn"
      ? { kind: "withdraw" }
      : { kind: "reactivate", sendEmail: input.sendEmail },
  );
}
