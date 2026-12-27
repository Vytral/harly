import "server-only";

import { and, asc, count, eq, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { ApiError } from "@harly/api";
import {
  applications,
  candidates,
  db,
  interviewFeedbackRequests,
  interviews,
  jobs,
  user,
} from "@harly/db";

import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import {
  FEEDBACK_MAX_NUDGES,
  FEEDBACK_NUDGE_EVERY_HOURS,
} from "@/features/interviews/feedback-requests";
import {
  actorHasPermission,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";

import {
  FEEDBACK_PAGE_SIZE,
  feedbackViews,
  type FeedbackFilter,
  type FeedbackPage,
  type FeedbackRow,
  type FeedbackView,
  type RemindState,
} from "./shared";

/**
 * Feedback still owed. A request shows only while its application is active and
 * the person exists, so a hire, rejection or erasure takes it off every list and
 * undoing the decision puts it back. Nothing here carries a rating or a comment:
 * submitted requests are not listed, so nobody learns what another said.
 */

const requestApplication = sql`coalesce(${interviewFeedbackRequests.applicationId}, ${interviews.applicationId})`;
const requester = alias(user, "feedback_requester");

function viewSql(actor: WorkspaceSearchActor, view: FeedbackView): SQL | undefined {
  if (view === "owed") return eq(interviewFeedbackRequests.userId, actor.userId);
  if (view === "asked") return eq(interviewFeedbackRequests.requestedById, actor.userId);
  return undefined;
}

/** The open requests of a view, in the actor's workspace and job scope. */
export function openRequestsWhere(actor: WorkspaceSearchActor, view: FeedbackView) {
  return and(
    eq(interviewFeedbackRequests.workspaceId, actor.workspaceId),
    eq(interviewFeedbackRequests.status, "pending"),
    eq(applications.workspaceId, actor.workspaceId),
    eq(applications.status, "active"),
    isNull(candidates.deletedAt),
    isNull(candidates.anonymizedAt),
    isNull(jobs.deletedAt),
    jobScopeSql(actor),
    viewSql(actor, view),
  );
}

export function assertView(actor: WorkspaceSearchActor, view: FeedbackView) {
  if (!feedbackViews(actor.permissions).includes(view)) {
    throw ApiError.forbidden("You do not have permission to see these requests.");
  }
}

export function remindState(
  row: { reminderCount: number; remindedAt: Date | null },
  now: Date,
): Exclude<RemindState, null> {
  if (row.reminderCount >= FEEDBACK_MAX_NUDGES) return "spent";
  const wait = FEEDBACK_NUDGE_EVERY_HOURS * 3_600_000;
  return row.remindedAt && now.getTime() - row.remindedAt.getTime() < wait ? "recently" : "ready";
}

export function mayRemind(
  actor: WorkspaceSearchActor,
  row: { requestedById: string | null; userId: string },
): boolean {
  if (row.userId === actor.userId) return false;
  if (actorHasPermission(actor, "interviews:manage")) return true;
  return row.requestedById === actor.userId && actorHasPermission(actor, "collab:write");
}

/** The full-precision due time, so paging never repeats or skips a row. */
const dueExact = sql<string>`to_char(${interviewFeedbackRequests.dueAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const CURSOR = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)\|([0-9a-f-]{36})$/i;

function afterCursor(cursor: string | null | undefined): SQL | undefined {
  if (!cursor) return undefined;
  const match = CURSOR.exec(Buffer.from(cursor, "base64url").toString());
  if (!match) throw ApiError.badRequest("Invalid cursor.");
  const due = sql`${match[1]}::timestamptz`;
  return or(
    sql`${interviewFeedbackRequests.dueAt} > ${due}`,
    and(
      sql`${interviewFeedbackRequests.dueAt} = ${due}`,
      sql`${interviewFeedbackRequests.id} > ${match[2]}::uuid`,
    ),
  );
}

function filterSql(filter: FeedbackFilter): SQL | undefined {
  return and(
    filter.jobId ? eq(applications.jobId, filter.jobId) : undefined,
    filter.reviewerId ? eq(interviewFeedbackRequests.userId, filter.reviewerId) : undefined,
  );
}

/** The total of a view, without its rows. */
export async function countFeedback(
  actor: WorkspaceSearchActor,
  view: FeedbackView,
  database: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0] = db,
): Promise<number> {
  assertView(actor, view);
  const [row] = await database
    .select({ total: count() })
    .from(interviewFeedbackRequests)
    .leftJoin(interviews, eq(interviews.id, interviewFeedbackRequests.interviewId))
    .innerJoin(applications, eq(applications.id, requestApplication))
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(openRequestsWhere(actor, view));
  return row?.total ?? 0;
}

export async function listFeedback(
  actor: WorkspaceSearchActor,
  filter: FeedbackFilter,
  { cursor, limit = FEEDBACK_PAGE_SIZE, now = new Date() }: { cursor?: string | null; limit?: number; now?: Date } = {},
): Promise<FeedbackPage> {
  assertView(actor, filter.view);
  const where = and(openRequestsWhere(actor, filter.view), filterSql(filter));
  const overdueSql = lt(interviewFeedbackRequests.dueAt, now);
  const size = Math.min(Math.max(limit, 1), 200);

  const [found, [totals]] = await Promise.all([
    db
      .select({
        id: interviewFeedbackRequests.id,
        interviewId: interviewFeedbackRequests.interviewId,
        userId: interviewFeedbackRequests.userId,
        requestedById: interviewFeedbackRequests.requestedById,
        note: interviewFeedbackRequests.note,
        dueAt: interviewFeedbackRequests.dueAt,
        dueExact,
        reminderCount: interviewFeedbackRequests.reminderCount,
        remindedAt: interviewFeedbackRequests.remindedAt,
        applicationId: applications.id,
        candidateId: candidates.id,
        firstName: candidates.firstName,
        lastName: candidates.lastName,
        jobTitle: jobs.title,
        reviewerName: user.name,
        requestedByName: requester.name,
      })
      .from(interviewFeedbackRequests)
      .leftJoin(interviews, eq(interviews.id, interviewFeedbackRequests.interviewId))
      .innerJoin(applications, eq(applications.id, requestApplication))
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .innerJoin(user, eq(user.id, interviewFeedbackRequests.userId))
      .leftJoin(requester, eq(requester.id, interviewFeedbackRequests.requestedById))
      .where(and(where, filter.overdue ? overdueSql : undefined, afterCursor(cursor)))
      .orderBy(asc(interviewFeedbackRequests.dueAt), asc(interviewFeedbackRequests.id))
      .limit(size + 1),
    db
      .select({
        total: count(),
        overdue: sql<number>`count(*) filter (where ${overdueSql})`.mapWith(Number),
      })
      .from(interviewFeedbackRequests)
      .leftJoin(interviews, eq(interviews.id, interviewFeedbackRequests.interviewId))
      .innerJoin(applications, eq(applications.id, requestApplication))
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .where(where),
  ]);

  const page = found.slice(0, size);
  // What a colleague was asked may give an opinion away to someone who owes theirs.
  const hidden = await hiddenScoreApplicationIds(
    actor,
    page.filter((row) => row.userId !== actor.userId).map((row) => row.applicationId),
  );
  const canCancel = actorHasPermission(actor, "collab:write") && filter.view !== "owed";
  const last = page.at(-1);
  return {
    total: filter.overdue ? (totals?.overdue ?? 0) : (totals?.total ?? 0),
    overdue: totals?.overdue ?? 0,
    nextCursor:
      found.length > size && last
        ? Buffer.from(`${last.dueExact}|${last.id}`).toString("base64url")
        : null,
    rows: page.map((row): FeedbackRow => {
      const late = now.getTime() - row.dueAt.getTime();
      return {
        id: row.id,
        kind: row.interviewId ? "interview" : "request",
        applicationId: row.applicationId,
        candidateId: row.candidateId,
        candidateName: `${row.firstName} ${row.lastName}`.trim(),
        jobTitle: row.jobTitle,
        interviewId: row.interviewId,
        reviewer: { id: row.userId, name: row.reviewerName },
        requestedByName: row.requestedByName,
        note: row.userId !== actor.userId && hidden.has(row.applicationId) ? null : row.note,
        dueAt: row.dueAt.toISOString(),
        overdueDays: late > 0 ? Math.floor(late / 86_400_000) : null,
        reminderCount: row.reminderCount,
        remindedAt: row.remindedAt?.toISOString() ?? null,
        remind: mayRemind(actor, row) ? remindState(row, now) : null,
        canCancel: canCancel && !row.interviewId,
      };
    }),
  };
}

/** The jobs and reviewers that appear in a view, for its filters. */
export async function listFeedbackFilterOptions(
  actor: WorkspaceSearchActor,
  view: FeedbackView,
): Promise<{ jobs: { id: string; title: string }[]; reviewers: { id: string; name: string }[] }> {
  assertView(actor, view);
  const rows = await db
    .selectDistinct({
      jobId: jobs.id,
      title: jobs.title,
      userId: interviewFeedbackRequests.userId,
      name: user.name,
    })
    .from(interviewFeedbackRequests)
    .leftJoin(interviews, eq(interviews.id, interviewFeedbackRequests.interviewId))
    .innerJoin(applications, eq(applications.id, requestApplication))
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .innerJoin(user, eq(user.id, interviewFeedbackRequests.userId))
    .where(openRequestsWhere(actor, view));
  const byName = <T>(entries: Map<string, T>, name: (entry: T) => string) =>
    [...entries.values()].sort((a, b) => name(a).localeCompare(name(b)));
  return {
    jobs: byName(new Map(rows.map((row) => [row.jobId, { id: row.jobId, title: row.title }])), (job) => job.title),
    reviewers: byName(new Map(rows.map((row) => [row.userId, { id: row.userId, name: row.name }])), (entry) => entry.name),
  };
}

/** The applications behind the actor's own open requests, for a review session over them. */
export async function listOwedApplicationIds(
  actor: WorkspaceSearchActor,
  limit: number,
): Promise<string[]> {
  if (!feedbackViews(actor.permissions).includes("owed")) return [];
  const rows = await db
    .select({ id: applications.id })
    .from(interviewFeedbackRequests)
    .leftJoin(interviews, eq(interviews.id, interviewFeedbackRequests.interviewId))
    .innerJoin(applications, eq(applications.id, requestApplication))
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(openRequestsWhere(actor, "owed"))
    .orderBy(asc(interviewFeedbackRequests.dueAt), asc(interviewFeedbackRequests.id))
    .limit(limit);
  return [...new Set(rows.map((row) => row.id))];
}

/** One open request inside the actor's scope, whoever it is for. */
export async function findOpenRequest(
  actor: WorkspaceSearchActor,
  requestId: string,
): Promise<{ userId: string; requestedById: string | null; reminderCount: number; remindedAt: Date | null } | null> {
  const [row] = await db
    .select({
      userId: interviewFeedbackRequests.userId,
      requestedById: interviewFeedbackRequests.requestedById,
      reminderCount: interviewFeedbackRequests.reminderCount,
      remindedAt: interviewFeedbackRequests.remindedAt,
    })
    .from(interviewFeedbackRequests)
    .leftJoin(interviews, eq(interviews.id, interviewFeedbackRequests.interviewId))
    .innerJoin(applications, eq(applications.id, requestApplication))
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(
      and(
        openRequestsWhere(actor, "all"),
        eq(interviewFeedbackRequests.id, requestId),
      ),
    )
    .limit(1);
  return row ?? null;
}
