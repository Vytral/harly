import "server-only";

import { and, count, eq, inArray, isNotNull, isNull, lt, ne } from "drizzle-orm";

import {
  applications,
  db,
  interviews,
  jobApprovalRequests,
  jobs,
  offers,
  type Job,
} from "@harly/db";

import { logAuditEvent } from "@/lib/audit-log";
import { createLogger } from "@/lib/logger";
import {
  persistDomainEvent,
  publishPersistedDomainEvents,
  type PersistedDomainEvent,
} from "@/server/events/emit";
import { emitWebhookEvent } from "@/server/webhooks/emit";

import { generateUniqueJobSlug } from "./slug";
import {
  jobTrashImpactIsEmpty,
  type JobClosedReason,
  type JobTrashImpact,
} from "./lifecycle-constants";
import { serializeJob } from "./serialize";
import { getPublishBlockers, type JobStatus } from "./validation";

/**
 * The one place a job changes status. The dashboard, MCP, the REST API, the
 * approval flow, the scheduler and the hire hook all call into this file, so
 * every transition runs the same checks, persists the same domain event, fires
 * the same webhook and leaves the same audit entry.
 *
 * Session-free: callers resolve who is acting and enforce permissions. The
 * functions here enforce data rules (publish blockers, pending approval,
 * nothing active when trashing).
 */

const log = createLogger("job-lifecycle");

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type JobLifecycleSource =
  | "dashboard"
  | "mcp"
  | "api"
  | "ai"
  | "approval"
  | "cron"
  | "hire";

export type JobLifecycleActor = {
  /** Null for the system (scheduler, hire hook). */
  userId: string | null;
  email?: string | null;
};

export const SYSTEM_ACTOR: JobLifecycleActor = { userId: null };

export type JobStatusFailureCode =
  | "jobNotFound"
  | "descriptionRequired"
  | "validThroughPast"
  | "pendingApproval";

/** Everything that must happen after the transaction that changed a job commits. */
export type JobLifecycleEffects = {
  workspaceId: string;
  job: Job;
  previousStatus: JobStatus;
  visibilityChange?: { from: Job["visibility"]; to: Job["visibility"] };
  event: PersistedDomainEvent;
  actor: JobLifecycleActor;
  source: JobLifecycleSource;
  auditAction: string;
  auditSeverity: "info" | "warning";
  reason: JobClosedReason | null;
  /** Deliver webhooks, realtime and audit. Safe to call once after commit. */
  publish: () => Promise<void>;
};

export type ApplyJobStatusResult =
  | { ok: false; code: JobStatusFailureCode }
  | {
      ok: true;
      job: Job;
      previousStatus: JobStatus;
      changed: boolean;
      effects: JobLifecycleEffects | null;
    };

export type ChangeJobStatusInput = {
  workspaceId: string;
  jobId: string;
  status: JobStatus;
  actor: JobLifecycleActor;
  source: JobLifecycleSource;
  /** Only read when closing. Defaults to "other". */
  closedReason?: JobClosedReason;
  /** The approval request being decided right now; lets approval publish. */
  approvalRequestId?: string;
  /** Scheduler guard: do nothing unless the posting really has expired. */
  onlyIfExpired?: boolean;
  now?: Date;
};

function eventNameFor(status: JobStatus) {
  return status === "open"
    ? "job.published"
    : status === "closed"
      ? "job.closed"
      : "job.updated";
}

async function persistJobEvent(
  tx: Tx,
  input: {
    name: "job.published" | "job.closed" | "job.updated";
    job: Job;
    actor: JobLifecycleActor;
    extra?: Record<string, unknown>;
  },
): Promise<PersistedDomainEvent> {
  return persistDomainEvent(tx, {
    name: input.name,
    workspaceId: input.job.workspaceId,
    actorId: input.actor.userId ?? undefined,
    aggregateType: "job",
    aggregateId: input.job.id,
    payload: { job: serializeJob(input.job), ...(input.extra ?? {}) },
  });
}

function buildEffects(input: {
  job: Job;
  previousStatus: JobStatus;
  visibilityChange?: { from: Job["visibility"]; to: Job["visibility"] };
  event: PersistedDomainEvent;
  actor: JobLifecycleActor;
  source: JobLifecycleSource;
  auditAction: string;
  auditSeverity?: "info" | "warning";
  reason?: JobClosedReason | null;
}): JobLifecycleEffects {
  const effects: JobLifecycleEffects = {
    workspaceId: input.job.workspaceId,
    job: input.job,
    previousStatus: input.previousStatus,
    visibilityChange: input.visibilityChange,
    event: input.event,
    actor: input.actor,
    source: input.source,
    auditAction: input.auditAction,
    auditSeverity: input.auditSeverity ?? "info",
    reason: input.reason ?? null,
    publish: () => publishJobLifecycleEffects(effects),
  };
  return effects;
}

/**
 * Deliver the side effects of a committed job change. Never throws: the change
 * is already stored, and a failing webhook or audit write must not turn a
 * successful publish into an error.
 */
export async function publishJobLifecycleEffects(
  effects: JobLifecycleEffects,
): Promise<void> {
  const { event, job, actor } = effects;
  try {
    await publishPersistedDomainEvents([event]);
    await emitWebhookEvent(
      effects.workspaceId,
      event.eventName as "job.published" | "job.closed" | "job.updated",
      { ...event.payload, eventId: event.eventId },
      {
        actorId: actor.userId ?? undefined,
        skipDomainEvent: true,
        eventId: event.eventId,
      },
    );
  } catch (error) {
    log.error({ error, jobId: job.id, event: event.eventName }, "job event delivery failed");
  }
  try {
    await logAuditEvent({
      workspaceId: effects.workspaceId,
      actorId: actor.userId ?? undefined,
      actorEmail: actor.email ?? undefined,
      action: effects.auditAction,
      resourceType: "job",
      resourceId: job.id,
      severity: effects.auditSeverity,
      metadata: {
        title: job.title,
        from: effects.previousStatus,
        status: job.status,
        ...(effects.visibilityChange
          ? { visibilityChange: effects.visibilityChange }
          : {}),
        reason: effects.reason,
        source: effects.source,
      },
    });
  } catch (error) {
    log.error({ error, jobId: job.id }, "job audit entry failed");
  }
}

/**
 * Change a job's status inside the caller's transaction. Returns the effects to
 * deliver after commit, or a failure code (nothing is written on failure).
 *
 * - Reopening keeps the original `publishedAt`; the first publication date is
 *   history, not something a reopen should rewrite.
 * - Opening needs a readable description and a closing date that is not past,
 *   and no pending approval unless that approval is the caller.
 * - Closing stamps `closedAt` and the reason; leaving `closed` clears both.
 */
export async function applyJobStatusChange(
  tx: Tx,
  input: ChangeJobStatusInput,
): Promise<ApplyJobStatusResult> {
  const now = input.now ?? new Date();
  const [job] = await tx
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.id, input.jobId),
        eq(jobs.workspaceId, input.workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .for("update")
    .limit(1);
  if (!job) return { ok: false, code: "jobNotFound" };

  const unchanged = {
    ok: true,
    job,
    previousStatus: job.status,
    changed: false,
    effects: null,
  } as const;
  if (job.status === input.status) return unchanged;
  if (
    input.onlyIfExpired &&
    !(job.validThrough && job.validThrough.getTime() < now.getTime())
  ) {
    return unchanged;
  }

  if (input.status === "open") {
    const [pending] = await tx
      .select({ id: jobApprovalRequests.id })
      .from(jobApprovalRequests)
      .where(
        and(
          eq(jobApprovalRequests.jobId, job.id),
          eq(jobApprovalRequests.status, "pending"),
        ),
      )
      .limit(1);
    if (pending && pending.id !== input.approvalRequestId) {
      return { ok: false, code: "pendingApproval" };
    }
    const [blocker] = getPublishBlockers(
      {
        description: job.description,
        contentSections: job.contentSections,
        validThrough: job.validThrough,
      },
      now,
    );
    if (blocker) return { ok: false, code: blocker };
  }

  const reason: JobClosedReason | null =
    input.status === "closed" ? (input.closedReason ?? "other") : null;
  const [next] = await tx
    .update(jobs)
    .set({
      status: input.status,
      publishedAt: input.status === "open" ? (job.publishedAt ?? now) : job.publishedAt,
      closedAt: input.status === "closed" ? now : null,
      closedReason: reason,
      updatedAt: now,
    })
    .where(eq(jobs.id, job.id))
    .returning();
  if (!next) return { ok: false, code: "jobNotFound" };

  const event = await persistJobEvent(tx, {
    name: eventNameFor(input.status),
    job: next,
    actor: input.actor,
    extra: {
      previousStatus: job.status,
      ...(reason ? { reason } : {}),
      ...(input.status === "draft" ? { change: "unpublished" } : {}),
    },
  });
  return {
    ok: true,
    job: next,
    previousStatus: job.status,
    changed: true,
    effects: buildEffects({
      job: next,
      previousStatus: job.status,
      event,
      actor: input.actor,
      source: input.source,
      auditAction: "job.status_changed",
      reason,
    }),
  };
}

export type ChangeJobStatusResult =
  | { ok: false; code: JobStatusFailureCode }
  | { ok: true; job: Job; previousStatus: JobStatus; changed: boolean };

/** Change a job's status and deliver its side effects. */
export async function changeJobStatus(
  input: ChangeJobStatusInput,
): Promise<ChangeJobStatusResult> {
  const result = await db.transaction((tx) => applyJobStatusChange(tx, input));
  if (!result.ok) return result;
  if (result.effects) await result.effects.publish();
  return {
    ok: true,
    job: result.job,
    previousStatus: result.previousStatus,
    changed: result.changed,
  };
}

/**
 * Record that a job's content was edited: persists `job.updated` in the caller's
 * transaction and returns the effects to deliver after commit.
 */
export async function recordJobUpdated(
  tx: Tx,
  input: {
    job: Job;
    actor: JobLifecycleActor;
    source: JobLifecycleSource;
    previousVisibility?: Job["visibility"];
  },
): Promise<JobLifecycleEffects> {
  const visibilityChange = input.previousVisibility !== undefined &&
      input.previousVisibility !== input.job.visibility
    ? { from: input.previousVisibility, to: input.job.visibility }
    : undefined;
  const event = await persistJobEvent(tx, {
    name: "job.updated",
    job: input.job,
    actor: input.actor,
    extra: {
      change: "edited",
      ...(visibilityChange ? { visibilityChange } : {}),
    },
  });
  return buildEffects({
    job: input.job,
    previousStatus: input.job.status,
    visibilityChange,
    event,
    actor: input.actor,
    source: input.source,
    auditAction: "job.updated",
  });
}

// ---------------------------------------------------------------------------
// Hiring fills the job
// ---------------------------------------------------------------------------

/**
 * Call inside the transaction that marks an application hired. Closes the job
 * with reason `filled` when hired applications reach `openings`, and returns the
 * effects to deliver once that transaction commits (`effects.publish()`), or
 * null when the job stays open.
 */
export async function onApplicationHired(input: {
  tx: Tx;
  workspaceId: string;
  jobId: string;
}): Promise<JobLifecycleEffects | null> {
  const { tx, workspaceId, jobId } = input;
  const [job] = await tx
    .select({ id: jobs.id, status: jobs.status, openings: jobs.openings })
    .from(jobs)
    .where(
      and(
        eq(jobs.id, jobId),
        eq(jobs.workspaceId, workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .for("update")
    .limit(1);
  if (!job || job.status !== "open") return null;

  const [hired] = await tx
    .select({ value: count() })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        eq(applications.jobId, jobId),
        eq(applications.status, "hired"),
      ),
    );
  if ((hired?.value ?? 0) < job.openings) return null;

  const result = await applyJobStatusChange(tx, {
    workspaceId,
    jobId,
    status: "closed",
    closedReason: "filled",
    actor: SYSTEM_ACTOR,
    source: "hire",
  });
  return result.ok ? result.effects : null;
}

/** Hired applications for a job, for the "2 of 3 filled" display. */
export async function countHiredApplications(
  workspaceId: string,
  jobIds: readonly string[],
): Promise<Map<string, number>> {
  if (jobIds.length === 0) return new Map();
  const rows = await db
    .select({ jobId: applications.jobId, value: count() })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        inArray(applications.jobId, [...jobIds]),
        eq(applications.status, "hired"),
      ),
    )
    .groupBy(applications.jobId);
  return new Map(rows.map((row) => [row.jobId, row.value]));
}

// ---------------------------------------------------------------------------
// Expiry
// ---------------------------------------------------------------------------

const EXPIRY_BATCH = 200;

/**
 * Close every open job whose closing date has passed. Called by the scheduler.
 * The hiring team is told through the `job.closed` event (reason `expired`).
 */
export async function closeExpiredJobs(
  now: Date = new Date(),
): Promise<{ closed: number; failed: number }> {
  const due = await db
    .select({ id: jobs.id, workspaceId: jobs.workspaceId })
    .from(jobs)
    .where(
      and(
        eq(jobs.status, "open"),
        isNull(jobs.deletedAt),
        isNotNull(jobs.validThrough),
        lt(jobs.validThrough, now),
      ),
    )
    .limit(EXPIRY_BATCH);

  let closed = 0;
  let failed = 0;
  for (const row of due) {
    try {
      const result = await changeJobStatus({
        workspaceId: row.workspaceId,
        jobId: row.id,
        status: "closed",
        closedReason: "expired",
        actor: SYSTEM_ACTOR,
        source: "cron",
        onlyIfExpired: true,
        now,
      });
      if (result.ok && result.changed) closed += 1;
    } catch (error) {
      failed += 1;
      log.error({ error, jobId: row.id }, "closing an expired job failed");
    }
  }
  return { closed, failed };
}

// ---------------------------------------------------------------------------
// Trash
// ---------------------------------------------------------------------------

/** What is still alive on a job: the work to resolve before it can go to the trash. */
export async function getJobTrashImpact(
  workspaceId: string,
  jobId: string,
  executor: typeof db | Tx = db,
): Promise<JobTrashImpact> {
  const [[active], [scheduled], [open]] = await Promise.all([
    executor
      .select({ value: count() })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, workspaceId),
          eq(applications.jobId, jobId),
          eq(applications.status, "active"),
        ),
      ),
    executor
      .select({ value: count() })
      .from(interviews)
      .where(
        and(
          eq(interviews.workspaceId, workspaceId),
          eq(interviews.jobId, jobId),
          eq(interviews.status, "scheduled"),
        ),
      ),
    executor
      .select({ value: count() })
      .from(offers)
      .where(
        and(
          eq(offers.workspaceId, workspaceId),
          eq(offers.jobId, jobId),
          inArray(offers.status, ["draft", "sent"]),
        ),
      ),
  ]);
  return {
    activeApplications: active?.value ?? 0,
    scheduledInterviews: scheduled?.value ?? 0,
    openOffers: open?.value ?? 0,
  };
}

export type TrashJobResult =
  | { ok: true; job: Job; effects: JobLifecycleEffects | null }
  | { ok: false; code: "jobNotFound" }
  | { ok: false; code: "jobHasActiveWork"; impact: JobTrashImpact };

/**
 * Move a job to the trash. Refuses while active applications, scheduled
 * interviews or open offers remain (they would stay alive for the candidate and
 * unreachable for the recruiter). A trashed job is closed, and a pending
 * approval request for it is cancelled.
 */
export async function trashJobSafely(input: {
  workspaceId: string;
  jobId: string;
  actor: JobLifecycleActor;
  source: JobLifecycleSource;
}): Promise<TrashJobResult> {
  const now = new Date();
  const result = await db.transaction(async (tx): Promise<TrashJobResult> => {
    const [job] = await tx
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.id, input.jobId),
          eq(jobs.workspaceId, input.workspaceId),
          isNull(jobs.deletedAt),
        ),
      )
      .for("update")
      .limit(1);
    if (!job) return { ok: false, code: "jobNotFound" };

    const impact = await getJobTrashImpact(input.workspaceId, job.id, tx);
    if (!jobTrashImpactIsEmpty(impact)) {
      return { ok: false, code: "jobHasActiveWork", impact };
    }

    await tx
      .update(jobApprovalRequests)
      .set({ status: "cancelled", decidedAt: now, updatedAt: now })
      .where(
        and(
          eq(jobApprovalRequests.jobId, job.id),
          eq(jobApprovalRequests.status, "pending"),
        ),
      );

    const wasClosed = job.status === "closed";
    const [next] = await tx
      .update(jobs)
      .set({
        deletedAt: now,
        status: "closed",
        closedAt: wasClosed ? (job.closedAt ?? now) : now,
        closedReason: wasClosed ? (job.closedReason ?? "other") : "cancelled",
        updatedAt: now,
      })
      .where(eq(jobs.id, job.id))
      .returning();
    if (!next) return { ok: false, code: "jobNotFound" };

    const effects = wasClosed
      ? null
      : buildEffects({
          job: next,
          previousStatus: job.status,
          event: await persistJobEvent(tx, {
            name: "job.closed",
            job: next,
            actor: input.actor,
            extra: { previousStatus: job.status, reason: "cancelled", trashed: true },
          }),
          actor: input.actor,
          source: input.source,
          auditAction: "job.trashed",
          auditSeverity: "warning",
          reason: "cancelled",
        });
    return { ok: true, job: next, effects };
  });

  if (result.ok) {
    if (result.effects) {
      await result.effects.publish();
    } else {
      await logAuditEvent({
        workspaceId: input.workspaceId,
        actorId: input.actor.userId ?? undefined,
        actorEmail: input.actor.email ?? undefined,
        action: "job.trashed",
        resourceType: "job",
        resourceId: result.job.id,
        severity: "warning",
        metadata: { title: result.job.title, source: input.source },
      });
    }
  }
  return result;
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if ((current as { code?: string }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function randomSuffix() {
  return Math.random().toString(36).slice(2, 8);
}

export type RestoreJobResult =
  | { ok: true; job: Job; slugChanged: boolean }
  | { ok: false; code: "jobNotFound" };

/**
 * Restore a job out of the trash as a DRAFT. It never comes back live: the
 * recruiter reviews it and publishes it again on purpose. Slugs are unique among
 * live jobs only, so a job trashed earlier may find its slug taken by a newer
 * one; it then returns under a fresh slug instead of failing.
 */
export async function restoreTrashedJob(input: {
  workspaceId: string;
  jobId: string;
  actor: JobLifecycleActor;
  source: JobLifecycleSource;
}): Promise<RestoreJobResult> {
  const [trashed] = await db
    .select({ id: jobs.id, slug: jobs.slug })
    .from(jobs)
    .where(
      and(
        eq(jobs.id, input.jobId),
        eq(jobs.workspaceId, input.workspaceId),
        isNotNull(jobs.deletedAt),
      ),
    )
    .limit(1);
  if (!trashed) return { ok: false, code: "jobNotFound" };

  let slug = trashed.slug;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const [taken] = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.workspaceId, input.workspaceId),
          eq(jobs.slug, slug),
          isNull(jobs.deletedAt),
          ne(jobs.id, input.jobId),
        ),
      )
      .limit(1);
    if (taken) {
      slug = await generateUniqueJobSlug(input.workspaceId, trashed.slug, input.jobId);
    }

    try {
      const restored = await db.transaction(async (tx) => {
        const now = new Date();
        const [job] = await tx
          .update(jobs)
          .set({
            deletedAt: null,
            slug,
            status: "draft",
            closedAt: null,
            closedReason: null,
            updatedAt: now,
          })
          .where(
            and(
              eq(jobs.id, input.jobId),
              eq(jobs.workspaceId, input.workspaceId),
              isNotNull(jobs.deletedAt),
            ),
          )
          .returning();
        if (!job) return null;
        const event = await persistJobEvent(tx, {
          name: "job.updated",
          job,
          actor: input.actor,
          extra: { change: "restored" },
        });
        return buildEffects({
          job,
          previousStatus: "closed",
          event,
          actor: input.actor,
          source: input.source,
          auditAction: "job.restored",
        });
      });
      if (!restored) return { ok: false, code: "jobNotFound" };
      await restored.publish();
      return {
        ok: true,
        job: restored.job,
        slugChanged: restored.job.slug !== trashed.slug,
      };
    } catch (error) {
      // A concurrent create/restore took the slug between check and update.
      if (!isUniqueViolation(error)) throw error;
      slug = `${trashed.slug}-${randomSuffix()}`;
    }
  }
  return { ok: false, code: "jobNotFound" };
}
