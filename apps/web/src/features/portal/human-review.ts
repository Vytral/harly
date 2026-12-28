import "server-only";

import { and, asc, eq, sql } from "drizzle-orm";

import { activityEvents, applications, db, jobHiringTeam, jobs, member, tasks } from "@harly/db";

import { getCandidateReviewDisclosure, type ReviewDisclosure } from "@/features/compliance/disclosure";
import { serializeTask } from "@/features/tasks/service";
import { createLogger } from "@/lib/logger";
import { enforcePersistentRateLimit, rateLimitResultFromError } from "@/server/api/ratelimit";
import { persistDomainEvent, publishPersistedDomainEvents } from "@/server/events/emit";

/**
 * "Ask a person to review my application". It is a task for whoever owns the
 * application, offered only where the workspace tells candidates about AI. It
 * reads nothing about the decision, so it behaves the same while a rejection is
 * held, and it never tells the candidate what became of the task.
 */

const log = createLogger("portal-human-review");

const REQUESTED = "application.human_review_requested";
export const MAX_REVIEW_MESSAGE_LENGTH = 2000;
const DUE_IN_DAYS = 7;

type Principal = { workspaceId: string; candidateId: string };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type ReviewPanel = { disclosure: ReviewDisclosure; requestedAt: Date | null };

async function requestedAt(database: Pick<typeof db, "select">, workspaceId: string, applicationId: string) {
  const [row] = await database
    .select({ at: activityEvents.createdAt })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.workspaceId, workspaceId),
        eq(activityEvents.entityType, "application"),
        eq(activityEvents.entityId, applicationId),
        eq(activityEvents.type, REQUESTED),
      ),
    )
    .limit(1);
  return row?.at ?? null;
}

/** Null where there is nothing to show: no notice, or not their application. */
export async function loadReviewPanel(principal: Principal, applicationId: string): Promise<ReviewPanel | null> {
  const disclosure = await getCandidateReviewDisclosure(principal, applicationId);
  if (!disclosure || !(disclosure.notice || disclosure.noticeWhenApplied)) return null;
  return { disclosure, requestedAt: await requestedAt(db, principal.workspaceId, applicationId) };
}

/** The application's owner, else someone on the job's team, else a workspace owner. */
async function reviewerFor(tx: Tx, workspaceId: string, job: { id: string; createdById: string | null }, ownerId: string | null) {
  const team = await tx
    .select({ userId: jobHiringTeam.userId })
    .from(jobHiringTeam)
    .where(and(eq(jobHiringTeam.workspaceId, workspaceId), eq(jobHiringTeam.jobId, job.id)))
    .orderBy(sql`case when ${jobHiringTeam.role} = 'recruiter' then 0 else 1 end`, asc(jobHiringTeam.createdAt));
  const active = await tx
    .select({ userId: member.userId, role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, workspaceId), eq(member.status, "active")))
    .orderBy(asc(member.createdAt));
  const isActive = new Set(active.map((row) => row.userId));
  return (
    [ownerId, ...team.map((row) => row.userId), job.createdById].find((id) => id && isActive.has(id)) ??
    active.find((row) => row.role === "owner")?.userId ??
    null
  );
}

export type ReviewRequestResult = { ok: true } | { ok: false; reason: "unavailable" | "rateLimited" };

/** One per application: asking again changes nothing and answers the same. */
export async function requestHumanReview(
  principal: Principal,
  applicationId: string,
  message: string,
): Promise<ReviewRequestResult> {
  const panel = await loadReviewPanel(principal, applicationId);
  if (!panel) return { ok: false, reason: "unavailable" };
  if (panel.requestedAt) return { ok: true };
  const { workspaceId, candidateId } = principal;
  try {
    await enforcePersistentRateLimit(`portal-review:${candidateId}`, { limit: 10, windowMs: 24 * 60 * 60_000 });
  } catch (error) {
    if (!rateLimitResultFromError(error)) throw error;
    return { ok: false, reason: "rateLimited" };
  }
  const text = message.trim().slice(0, MAX_REVIEW_MESSAGE_LENGTH);

  const created = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`human-review:${applicationId}`}))`);
    if (await requestedAt(tx, workspaceId, applicationId)) return null;
    const [application] = await tx
      .select({ ownerId: applications.ownerId, jobId: jobs.id, jobTitle: jobs.title, createdById: jobs.createdById })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, applicationId)));
    const reviewer = await reviewerFor(tx, workspaceId, { id: application!.jobId, createdById: application!.createdById }, application!.ownerId);
    if (!reviewer) throw new Error("This workspace has nobody to review an application.");

    const [task] = await tx
      .insert(tasks)
      .values({
        workspaceId,
        title: `Review requested: ${application!.jobTitle}`,
        description: ["The candidate asked for a person to review their application.", text].filter(Boolean).join("\n\n"),
        priority: "high",
        dueDate: new Date(Date.now() + DUE_IN_DAYS * 24 * 60 * 60_000),
        ownerId: reviewer,
        createdById: reviewer,
        candidateId,
        applicationId,
        jobId: application!.jobId,
      })
      .returning();
    await tx.insert(activityEvents).values({
      workspaceId,
      actorId: null,
      entityType: "application",
      entityId: applicationId,
      type: REQUESTED,
      metadata: { taskId: task!.id },
    });
    const event = await persistDomainEvent(tx, {
      name: "task.created",
      workspaceId,
      aggregateType: "task",
      aggregateId: task!.id,
      payload: { task: serializeTask(task!) },
    });
    return { event, taskId: task!.id, reviewer, jobId: application!.jobId, jobTitle: application!.jobTitle };
  });
  if (!created) return { ok: true };

  await publishPersistedDomainEvents([created.event]);
  // The task is there either way; its due date reminds the owner too.
  await tellReviewer(principal, applicationId, created).catch((error) =>
    log.error({ error }, "the reviewer could not be notified of a review request"),
  );
  return { ok: true };
}

async function tellReviewer(
  { workspaceId, candidateId }: Principal,
  applicationId: string,
  input: { taskId: string; reviewer: string; jobId: string; jobTitle: string },
) {
  const { notify } = await import("@/features/comms/notify");
  await notify({
    workspaceId,
    actorUserId: null,
    surface: "system",
    event: {
      kind: "team",
      type: "assignment",
      applicationId,
      candidateId,
      jobId: input.jobId,
      recipients: [input.reviewer],
    },
    notificationType: "task.assigned",
    dedupeKey: `human-review:${input.taskId}`,
    href: "/dashboard/tasks",
    copy: { key: "humanReviewRequested", values: { job: input.jobTitle } },
    metadata: { candidateId, jobId: input.jobId },
  });
}
