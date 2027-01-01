import "server-only";

import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  jobStages,
  jobs,
  offers,
  organization,
  rateLimitBuckets,
  workspaceSettings,
} from "@harly/db";

import { awaitingAnswerSql } from "@/features/applications/imported";
import { notify } from "@/features/comms";
import { resolveInterviewTimeZone } from "@/lib/email/interview-time";

import { expectedBy } from "./expectations";
import { loadCandidateExpectations } from "./expectations-data";
import { asCandidateSees } from "./rejection-visibility";

const BATCH = 500;

/**
 * Tells the team, once, that an application passed the response date its
 * candidate was given. The candidate is never told it is late. The date is the
 * one the candidate has seen; only applications that are really active count,
 * so a held rejection raises nothing.
 */
export async function notifyOverdueResponses(now = new Date(), workspaceId?: string): Promise<number> {
  const due = await db
    .select({
      id: applications.id,
      workspaceId: applications.workspaceId,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
      ownerId: applications.ownerId,
      status: applications.status,
      currentStageId: applications.currentStageId,
      appliedAt: applications.appliedAt,
      updatedAt: applications.updatedAt,
      jobStatus: jobs.status,
      jobTitle: jobs.title,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      timeZone: candidates.timezone,
      offerShown: sql<boolean>`exists (select 1 from ${offers} where ${offers.applicationId} = ${applications.id}
        and ${offers.status} in ('sent', 'accepted', 'declined', 'expired'))`,
      offerPending: sql<boolean>`exists (select 1 from ${offers} where ${offers.applicationId} = ${applications.id}
        and ${offers.status} = 'sent')`,
    })
    .from(applications)
    .innerJoin(organization, eq(organization.id, applications.workspaceId))
    .innerJoin(jobs, and(eq(jobs.id, applications.jobId), isNull(jobs.deletedAt)))
    .innerJoin(candidates, and(eq(candidates.id, applications.candidateId), isNull(candidates.deletedAt)))
    .leftJoin(jobStages, eq(jobStages.id, applications.currentStageId))
    .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, applications.workspaceId))
    .where(
      and(
        eq(applications.status, "active"),
        eq(jobs.status, "open"),
        awaitingAnswerSql(),
        workspaceId ? eq(applications.workspaceId, workspaceId) : undefined,
        sql`${workspaceSettings.portalShowApplicationStatus} is distinct from false`,
        // Nothing configured, nothing to check: the whole job costs one query.
        or(isNotNull(workspaceSettings.candidateResponseDays), isNotNull(jobStages.candidateResponseDays),
          // A hidden offer step shows the stage before it, which may have a time of its own.
          sql`exists (select 1 from ${jobStages} s where s.job_id = ${applications.jobId} and s.candidate_response_days is not null)`),
      ),
    );

  const byWorkspace = new Map<string, typeof due>();
  for (const row of due) {
    const rows = byWorkspace.get(row.workspaceId);
    if (rows) rows.push(row);
    else byWorkspace.set(row.workspaceId, [row]);
  }

  let told = 0;
  for (const [workspace, all] of byWorkspace) {
    for (let start = 0; start < all.length; start += BATCH) {
      const rows = all.slice(start, start + BATCH);
      const expectations = await loadCandidateExpectations(
        { workspaceId: workspace },
        await asCandidateSees(workspace, rows),
        (row) => ({ shown: row.offerShown, pending: row.offerPending }),
      );
      for (const row of rows) {
        const expectation = expectations.get(row.id);
        if (!expectation?.enteredAt || expectation.days === null) continue;
        const { by, overdue } = expectedBy({
          enteredAt: expectation.enteredAt,
          days: expectation.days,
          now,
          timeZone: resolveInterviewTimeZone(row.timeZone),
        });
        if (!overdue) continue;

        // Marked after telling, and kept: dismissing the notice must not bring it back.
        const key = `response-overdue:${row.id}:${by}`;
        const [done] = await db
          .select({ key: rateLimitBuckets.key })
          .from(rateLimitBuckets)
          .where(eq(rateLimitBuckets.key, key))
          .limit(1);
        if (done) continue;

        const candidateName = `${row.firstName} ${row.lastName}`.trim();
        await notify({
          workspaceId: workspace,
          event: {
            kind: "team",
            type: "candidate.reply",
            applicationId: row.id,
            candidateId: row.candidateId,
            jobId: row.jobId,
            ...(row.ownerId ? { recipients: [row.ownerId] } : {}),
          },
          actorUserId: null,
          surface: "system",
          notificationType: "candidate.response_overdue",
          dedupeKey: key,
          href: `/dashboard/candidates/${row.candidateId}`,
          copy: { key: "candidateResponseOverdue", values: { name: candidateName, job: row.jobTitle } },
        });
        await db
          .insert(rateLimitBuckets)
          .values({ key, count: 1, resetAt: new Date("9999-01-01T00:00:00Z") })
          .onConflictDoNothing();
        told += 1;
      }
    }
  }
  return told;
}
