import "server-only";

import { and, count, desc, eq, isNull, sql, not } from "drizzle-orm";

import { applications, candidates, db, jobs, jobStages } from "@harly/db";

import { withoutJit } from "@/lib/db-jit";

import { myApplicationSql } from "@/features/applications/mine";
import { candidateAvatarFallbackSrcs } from "@/lib/candidate-avatar";
import { getWorkspaceGravatarEnabled } from "@/lib/gravatar";
import { DEFAULT_STAGE_SLA_DAYS, effectiveSlaDays } from "@/features/pipeline/sla";
import { overSlaSql, stageEnteredAtSql } from "@/features/pipeline/sla-sql";
import { quietFollowUpSql } from "@/features/tasks/follow-up-sql";
import {
  actorHasPermission,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { daysSince } from "@/lib/date";

export type NoMovementItem = {
  applicationId: string;
  candidateId: string;
  name: string;
  avatarUrl: string | null;
  avatarFallbackSrcs: string[];
  job: string;
  stage: string;
  daysInStage: number;
  slaDays: number;
};

/**
 * "No movement": my active applications past their stage's SLA, the ones that
 * have waited longest past it first. "Mine" is the same rule as the directory
 * filter (owned by me, or unowned on a job whose hiring team I am on), and the
 * list stays inside the actor's job scope. `total` is the real count; `limit`
 * only trims `items`.
 */
export async function getNoMovement(
  actor: WorkspaceSearchActor,
  { limit }: { limit?: number } = {},
): Promise<{ total: number; items: NoMovementItem[] }> {
  if (!actorHasPermission(actor, "candidates:view")) return { total: 0, items: [] };

  const where = and(
    eq(applications.workspaceId, actor.workspaceId),
    overSlaSql(),
    not(quietFollowUpSql(actor.workspaceId)),
    myApplicationSql({ workspaceId: actor.workspaceId, userId: actor.userId }),
    jobScopeSql(actor),
  );
  const countQuery = () =>
    db
      .select({ total: count() })
      .from(applications)
      .innerJoin(
        candidates,
        and(
          eq(candidates.workspaceId, actor.workspaceId),
          eq(candidates.id, applications.candidateId),
          isNull(candidates.deletedAt),
          isNull(candidates.anonymizedAt),
        ),
      )
      .innerJoin(
        jobs,
        and(
          eq(jobs.workspaceId, actor.workspaceId),
          eq(jobs.id, applications.jobId),
          isNull(jobs.deletedAt),
        ),
      )
      .innerJoin(
        jobStages,
        and(
          eq(jobStages.workspaceId, actor.workspaceId),
          eq(jobStages.id, applications.currentStageId),
        ),
      )
      .where(where);

  const [totalRow, rows, gravatarEnabled] = await Promise.all([
    countQuery(),
    withoutJit((database) => database
      .select({
        applicationId: applications.id,
        candidateId: candidates.id,
        first: candidates.firstName,
        last: candidates.lastName,
        email: candidates.email,
        avatarUrl: candidates.avatarUrl,
        githubUrl: candidates.githubUrl,
        job: jobs.title,
        stage: jobStages.name,
        slaDays: jobStages.slaDays,
        enteredAt: stageEnteredAtSql(),
      })
      .from(applications)
      .innerJoin(
        candidates,
        and(
          eq(candidates.workspaceId, actor.workspaceId),
          eq(candidates.id, applications.candidateId),
          isNull(candidates.deletedAt),
          isNull(candidates.anonymizedAt),
        ),
      )
      .innerJoin(
        jobs,
        and(
          eq(jobs.workspaceId, actor.workspaceId),
          eq(jobs.id, applications.jobId),
          isNull(jobs.deletedAt),
        ),
      )
      .innerJoin(
        jobStages,
        and(
          eq(jobStages.workspaceId, actor.workspaceId),
          eq(jobStages.id, applications.currentStageId),
        ),
      )
      .where(where)
      // Longest past its SLA first; the id keeps the order stable.
      .orderBy(
        desc(
          sql`extract(epoch from (now() - ${stageEnteredAtSql()})) / 86400 - coalesce(${jobStages.slaDays}, ${DEFAULT_STAGE_SLA_DAYS})`,
        ),
        applications.id,
      )
      .limit(limit ?? 50)),
    getWorkspaceGravatarEnabled(actor.workspaceId),
  ]);

  return {
    total: Number(totalRow[0]?.total ?? 0),
    items: rows.map((row) => ({
      applicationId: row.applicationId,
      candidateId: row.candidateId,
      name: `${row.first} ${row.last}`,
      avatarUrl: row.avatarUrl,
      avatarFallbackSrcs: candidateAvatarFallbackSrcs(row.email, row.githubUrl, { gravatarEnabled }),
      job: row.job,
      stage: row.stage,
      daysInStage: daysSince(row.enteredAt),
      slaDays: effectiveSlaDays(row.slaDays),
    })),
  };
}
