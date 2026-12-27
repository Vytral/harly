import "server-only";

import { and, asc, count, eq, gte, isNull, lt, ne } from "drizzle-orm";

import { candidates, db, interviews, jobs } from "@harly/db";

import { resolveWindow } from "@/features/reports/window";
import { actorHasPermission, jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";

import { interviewIsMineSql } from "./data";

/**
 * The interviews this person is on today, canceled ones excluded. The count on
 * Home and the list it opens are the same query.
 */

type Database = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];
type Today = { timeZone: string; now?: Date };

const maySee = (actor: WorkspaceSearchActor) =>
  actorHasPermission(actor, "interviews:manage") || actorHasPermission(actor, "interviews:feedback");

function whereToday(actor: WorkspaceSearchActor, { timeZone, now = new Date() }: Today) {
  const day = resolveWindow(1, timeZone, now);
  return and(
    eq(interviews.workspaceId, actor.workspaceId),
    interviewIsMineSql(actor.userId),
    gte(interviews.scheduledAt, day.from),
    lt(interviews.scheduledAt, day.to),
    ne(interviews.status, "canceled"),
  );
}

const joinCandidate = (actor: WorkspaceSearchActor) =>
  and(
    eq(candidates.workspaceId, actor.workspaceId),
    eq(candidates.id, interviews.candidateId),
    isNull(candidates.deletedAt),
    isNull(candidates.anonymizedAt),
  );
const joinJob = (actor: WorkspaceSearchActor) =>
  and(
    eq(jobs.workspaceId, actor.workspaceId),
    eq(jobs.id, interviews.jobId),
    isNull(jobs.deletedAt),
    jobScopeSql(actor),
  );

export async function countMyInterviewsToday(
  actor: WorkspaceSearchActor,
  today: Today,
  database: Database = db,
): Promise<number> {
  if (!maySee(actor)) return 0;
  const [row] = await database
    .select({ value: count() })
    .from(interviews)
    .innerJoin(candidates, joinCandidate(actor))
    .innerJoin(jobs, joinJob(actor))
    .where(whereToday(actor, today));
  return row?.value ?? 0;
}

export async function listMyInterviewsToday(actor: WorkspaceSearchActor, today: Today) {
  if (!maySee(actor)) return [];
  return db
    .select({
      id: interviews.id,
      scheduledAt: interviews.scheduledAt,
      type: interviews.type,
      title: interviews.title,
      candidateId: candidates.id,
      applicationId: interviews.applicationId,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      jobTitle: jobs.title,
    })
    .from(interviews)
    .innerJoin(candidates, joinCandidate(actor))
    .innerJoin(jobs, joinJob(actor))
    .where(whereToday(actor, today))
    .orderBy(asc(interviews.scheduledAt), asc(interviews.id));
}
