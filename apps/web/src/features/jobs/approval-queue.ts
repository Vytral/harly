import "server-only";

import { and, asc, eq, isNull, sql } from "drizzle-orm";

import { db, jobApprovalRequests, jobs } from "@harly/db";

import { notSampleRecordSql } from "@/features/reports/sample-records";
import { actorHasPermission, jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";

/** Jobs waiting for this person's approval, oldest request first. */

type Database = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

const allowed = (actor: WorkspaceSearchActor) =>
  actorHasPermission(actor, "jobs:approve") && actorHasPermission(actor, "jobs:view");

const joinJob = (actor: WorkspaceSearchActor) =>
  and(
    eq(jobs.id, jobApprovalRequests.jobId),
    eq(jobs.workspaceId, actor.workspaceId),
    eq(jobs.status, "draft"),
    isNull(jobs.deletedAt),
    notSampleRecordSql("job", jobs.id, jobs.workspaceId),
    jobScopeSql(actor),
  );

const whereMine = (actor: WorkspaceSearchActor) =>
  and(
    eq(jobApprovalRequests.workspaceId, actor.workspaceId),
    eq(jobApprovalRequests.status, "pending"),
    eq(jobApprovalRequests.approverId, actor.userId),
  );

export async function countJobsToApprove(
  actor: WorkspaceSearchActor,
  database: Database = db,
): Promise<number> {
  if (!allowed(actor)) return 0;
  const [row] = await database
    .select({ value: sql<number>`count(distinct ${jobs.id})::int` })
    .from(jobApprovalRequests)
    .innerJoin(jobs, joinJob(actor))
    .where(whereMine(actor));
  return row?.value ?? 0;
}

export async function listJobsToApprove(actor: WorkspaceSearchActor) {
  if (!allowed(actor)) return [];
  return db
    .select({ id: jobs.id, title: jobs.title, department: jobs.department, location: jobs.location })
    .from(jobApprovalRequests)
    .innerJoin(jobs, joinJob(actor))
    .where(whereMine(actor))
    .groupBy(jobs.id)
    .orderBy(asc(sql`min(${jobApprovalRequests.createdAt})`), asc(jobs.id));
}
