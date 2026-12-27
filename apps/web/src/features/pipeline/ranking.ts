import "server-only";

import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";

import { aiEvaluations, applications, candidates, db, jobs } from "@harly/db";

import { pipelineColumnOrder, readableEvaluations } from "@/features/pipeline/pages";
import { actorHasPermission, jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";
import { RULES_EVALUATION_VERSION } from "@/lib/evaluation/version";
import { candidateAvatarFallbackSrcs } from "@/lib/candidate-avatar";
import { getWorkspaceGravatarEnabled } from "@/lib/gravatar";
import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import type { PipelineApplication } from "@/features/pipeline/data";

/**
 * The suggested order above the pipeline: a job's active applications by
 * score. It has its own counts and pages because the board only holds what is
 * on screen.
 */

/** An evaluation without a score is still one; old rules results are redone. */
const needsEvaluation = sql<boolean>`(${aiEvaluations.recommendation} is null or (${aiEvaluations.source} = 'rules' and split_part(coalesce(${aiEvaluations.engineVersion}, ''), ':', 1) <> ${RULES_EVALUATION_VERSION}))`;

/** Applications whose evaluation blind feedback keeps from the viewer. */
async function hiddenFrom(actor: WorkspaceSearchActor): Promise<SQL> {
  const hidden = await hiddenScoreApplicationIds(actor);
  return hidden.size > 0 ? inArray(applications.id, [...hidden]) : sql`false`;
}

function activeOfJob(actor: WorkspaceSearchActor, jobId: string) {
  return {
    candidates: and(
      eq(candidates.workspaceId, actor.workspaceId),
      eq(candidates.id, applications.candidateId),
      isNull(candidates.deletedAt),
    ),
    jobs: and(
      eq(jobs.workspaceId, actor.workspaceId),
      eq(jobs.id, applications.jobId),
      isNull(jobs.deletedAt),
      jobScopeSql(actor),
    ),
    evaluations: and(
      eq(aiEvaluations.workspaceId, actor.workspaceId),
      eq(aiEvaluations.applicationId, applications.id),
    ),
    where: and(
      eq(applications.workspaceId, actor.workspaceId),
      eq(applications.jobId, jobId),
      eq(applications.status, "active"),
    ),
  };
}

export async function getRankingCounts(actor: WorkspaceSearchActor, jobId: string) {
  if (!actorHasPermission(actor, "candidates:view")) return { active: 0, unrated: 0 };
  const on = activeOfJob(actor, jobId);
  const hidden = await hiddenFrom(actor);
  const [row] = await db
    .select({
      active: sql<number>`count(*)::int`,
      unrated: sql<number>`(count(*) filter (where ${needsEvaluation} and not (${hidden})))::int`,
    })
    .from(applications)
    .innerJoin(candidates, on.candidates)
    .innerJoin(jobs, on.jobs)
    .leftJoin(aiEvaluations, on.evaluations)
    .where(on.where);
  return { active: row?.active ?? 0, unrated: row?.unrated ?? 0 };
}

export type RankedApplication = Pick<
  PipelineApplication,
  | "id"
  | "candidateId"
  | "currentStageId"
  | "candidateFirstName"
  | "candidateLastName"
  | "candidateEmail"
  | "candidateHeadline"
  | "candidateAvatarUrl"
  | "candidateAvatarFallbackSrcs"
  | "aiScore"
  | "aiSummary"
  | "evidenceCoverage"
  | "scoreFacts"
  | "evaluationHidden"
  | "aiUsedResume"
  | "aiRecommendation"
  | "evaluationSource"
  | "evaluationEngineVersion"
> & { needsEvaluation: boolean };

export async function listRankedApplications(
  actor: WorkspaceSearchActor,
  jobId: string,
  { offset, limit }: { offset: number; limit: number },
): Promise<RankedApplication[]> {
  if (!actorHasPermission(actor, "candidates:view")) return [];
  const on = activeOfJob(actor, jobId);
  const hidden = await hiddenFrom(actor);
  // The score on screen: a person's review replaces the automatic one. A hidden
  // one must not show through its place in the order either.
  const visibleScore = sql<number | null>`case when ${hidden} then null when ${aiEvaluations.reviewedAt} is not null then ${aiEvaluations.reviewedScore} else ${aiEvaluations.score} end`;
  const rows = await db
    .select({
      id: applications.id,
      candidateId: applications.candidateId,
      currentStageId: applications.currentStageId,
      candidateFirstName: candidates.firstName,
      candidateLastName: candidates.lastName,
      candidateEmail: candidates.email,
      candidateHeadline: candidates.headline,
      candidateAvatarUrl: candidates.avatarUrl,
      candidateGithubUrl: candidates.githubUrl,
      aiScore: aiEvaluations.score,
      aiSummary: aiEvaluations.summary,
      evidenceCoverage: aiEvaluations.evidenceCoverage,
      rubricId: aiEvaluations.rubricId,
      aiUsedResume: aiEvaluations.usedResume,
      aiRecommendation: aiEvaluations.recommendation,
      evaluationSource: aiEvaluations.source,
      evaluationEngineVersion: aiEvaluations.engineVersion,
      needsEvaluation: sql<boolean>`${needsEvaluation} and not (${hidden})`,
    })
    .from(applications)
    .innerJoin(candidates, on.candidates)
    .innerJoin(jobs, on.jobs)
    .leftJoin(aiEvaluations, on.evaluations)
    .where(on.where)
    // No score is not a low score: those follow the scored ones.
    .orderBy(sql`${visibleScore} desc nulls last`, ...pipelineColumnOrder)
    .offset(offset)
    .limit(limit);
  const gravatarEnabled = await getWorkspaceGravatarEnabled(actor.workspaceId);
  const readable = await readableEvaluations(actor, rows);
  return readable.map(({ candidateGithubUrl, ...row }) => ({
    ...row,
    evaluationSource: row.evaluationSource === "rules" ? "rules" : row.evaluationSource ? "ai" : null,
    candidateAvatarFallbackSrcs: candidateAvatarFallbackSrcs(row.candidateEmail, candidateGithubUrl, {
      gravatarEnabled,
    }),
  }));
}
