import "server-only";

import type { Recommendation } from "@/lib/evaluation/projection";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  notInArray,
  not,
} from "drizzle-orm";

import { db } from "@harly/db";
import {
  aiEvaluations,
  applications,
  applicationStatusForStage,
  candidates,
  effectiveStageKind,
  jobHiringTeam,
  jobs,
  jobStages,
  type StageKind,
} from "@harly/db";
import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  actorHasPermission,
  jobScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import type { FilterParams } from "@/features/filters/candidate-filter";
import { pipelineFilter } from "@/features/pipeline/filter";
import { loadPipelinePage } from "@/features/pipeline/pages";
import { ALL_STAGES, PIPELINE_PAGE_SIZE } from "@/features/pipeline/paging";
import { getRankingCounts } from "@/features/pipeline/ranking";
import type { ScoreFacts } from "@/lib/evaluation/score-facts";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { overSlaSql } from "@/features/pipeline/sla-sql";
import { quietFollowUpSql } from "@/features/tasks/follow-up-sql";
import type { JobStageOption } from "@/features/pipeline/stage-options";

export type PipelineJobOption = {
  id: string;
  title: string;
  status: "draft" | "open" | "closed";
};

export type PipelineStage = {
  id: string;
  name: string;
  /** What the stage means to the product; the display name is cosmetic. */
  kind: StageKind;
  color: string | null;
  order: number;
  /** The stage's own SLA in days; null means the workspace default applies. */
  slaDays: number | null;
  emailConfig: {
    candidateUpdatesEnabled: boolean;
  };
};

export type PipelineApplication = {
  id: string;
  workspaceId: string;
  jobId: string;
  jobTitle: string;
  candidateId: string;
  currentStageId: string;
  pipelineOrder: number;
  candidateFirstName: string;
  candidateLastName: string;
  candidateEmail: string;
  candidateHeadline: string | null;
  candidateAvatarUrl: string | null;
  candidateAvatarFallbackSrcs: string[];
  source: string | null;
  status: "active" | "hired" | "rejected" | "withdrawn";
  appliedAt: string;
  createdAt: string;
  lastStageMovedAt: string | null;
  /** SLA that applies to the current stage (its own, else the default). */
  slaDays: number;
  ownerId: string | null;
  ownerName: string | null;
  ownerImage?: string | null;
  aiScore: number | null;
  /** Score with its evidence coverage; null when there is no evaluation. */
  scoreFacts?: ScoreFacts | null;
  /** Blind feedback: the viewer owes feedback, so the evaluation is withheld. */
  evaluationHidden?: boolean;
  /** Share of the criteria weight with evidence (0-100). */
  evidenceCoverage: number | null;
  evaluationSource: "ai" | "rules" | null;
  evaluationEngineVersion: string | null;
  aiRecommendation: Recommendation | null;
  aiSummary: string | null;
  aiUsedResume: boolean | null;
  isFeaturedReferral: boolean;
  /** An offer on this application was accepted: it may be hired (step gate). */
  hasAcceptedOffer: boolean;
};

export type PipelineData =
  | {
      kind: "empty";
      jobs: [];
    }
  | {
      kind: "ready";
      jobs: PipelineJobOption[];
      selectedJob: PipelineJobOption;
      stages: PipelineStage[];
      /** The first cards of each column (board) or of the list's tab. */
      applications: PipelineApplication[];
      /** Per stage (board) or tab (list): the ids of its cards, in order. */
      windows: Record<string, string[]>;
      /** Matching applications per stage id, and in all. */
      counts: Record<string, number>;
      total: number;
      /** Per stage (board) or tab (list): where the next cards start. */
      cursors: Record<string, string | null>;
      /** Applications of the job before filtering. */
      jobTotal: number;
      ranking: { active: number; unrated: number };
      /** The viewer is on the selected job's hiring team ("My candidates" includes its unowned applications). */
      onHiringTeam: boolean;
    };

/**
 * Whether a job is inside the actor's role scope. Unrestricted actors always
 * pass without a query; a restricted actor passes only for an in-scope, live job.
 */
async function jobInActorScope(actor: WorkspaceSearchActor, jobId: string) {
  const scope = jobScopeSql(actor);
  if (!scope) return true;
  const [row] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        eq(jobs.id, jobId),
        isNull(jobs.deletedAt),
        scope,
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function getDefaultPipelineJobId(actor: WorkspaceSearchActor) {
  const scope = jobScopeSql(actor);
  const [openJobWithApplications] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .innerJoin(
      applications,
      and(
        eq(applications.workspaceId, actor.workspaceId),
        eq(applications.jobId, jobs.id),
      ),
    )
    .where(
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        eq(jobs.status, "open"),
        isNull(jobs.deletedAt),
        scope,
      ),
    )
    .orderBy(desc(jobs.createdAt))
    .limit(1);

  if (openJobWithApplications) {
    return openJobWithApplications.id;
  }

  const [latestJob] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        isNull(jobs.deletedAt),
        scope,
      ),
    )
    .orderBy(desc(jobs.createdAt))
    .limit(1);

  return latestJob?.id ?? null;
}

export function normalizeStageEmailConfig(value: unknown) {
  if (
    typeof value === "object" &&
    value !== null &&
    "candidateUpdatesEnabled" in value &&
    typeof value.candidateUpdatesEnabled === "boolean"
  ) {
    return {
      candidateUpdatesEnabled: value.candidateUpdatesEnabled,
    };
  }

  return { candidateUpdatesEnabled: true };
}

export type NextStage = {
  id: string;
  name: string;
  kind: StageKind;
  order: number;
};

/**
 * The stage immediately after `currentStageId` in a job's ordered pipeline.
 * Returns null when the application is already in the final stage (or the job
 * has no stages). Powers the contextual "Move → [next stage]" CTA.
 */
export async function getNextStage(
  jobId: string,
  currentStageId: string | null,
): Promise<NextStage | null> {
  const { organization: workspace } = await getWorkspaceContext();
  const actor = await resolveSearchActor();
  if (!(await jobInActorScope(actor, jobId))) return null;

  const rows = await db
    .select({
      id: jobStages.id,
      name: jobStages.name,
      kind: jobStages.kind,
      order: jobStages.order,
    })
    .from(jobStages)
    .where(
      and(
        eq(jobStages.workspaceId, workspace.id),
        eq(jobStages.jobId, jobId),
        isNull(jobStages.archivedAt),
      ),
    )
    .orderBy(asc(jobStages.order));

  const stages = rows.map(({ kind, ...stage }) => ({
    ...stage,
    kind: effectiveStageKind({ kind, name: stage.name }),
  }));
  if (stages.length === 0) return null;

  // A current stage that is archived is no longer part of the pipeline, so
  // there is no meaningful "next" step to offer for it.
  if (currentStageId === null) return stages[0] ?? null;
  const currentIndex = stages.findIndex((stage) => stage.id === currentStageId);
  if (currentIndex < 0) return null;

  // Terminal stages are not followed by another actionable stage. A pipeline
  // may order the default `Rejected` stage after `Hired`, but advancing a hired
  // candidate into rejected would be semantically wrong.
  if (applicationStatusForStage(stages[currentIndex]) !== "active") {
    return null;
  }

  return stages[currentIndex + 1] ?? null;
}

/**
 * Active stages of several jobs in one query, in pipeline order, keyed by job.
 * Jobs outside the actor's role scope are left out, so callers never learn
 * about a pipeline they cannot see. Replaces a `getNextStage` call per job.
 */
export async function listActiveStagesForJobs(
  jobIds: readonly string[],
): Promise<Record<string, JobStageOption[]>> {
  const uniqueJobIds = [...new Set(jobIds)];
  if (uniqueJobIds.length === 0) return {};
  const { organization: workspace } = await getWorkspaceContext();
  const actor = await resolveSearchActor();

  const rows = await db
    .select({
      jobId: jobStages.jobId,
      id: jobStages.id,
      name: jobStages.name,
      kind: jobStages.kind,
      order: jobStages.order,
      emailConfig: jobStages.emailConfig,
    })
    .from(jobStages)
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, workspace.id),
        eq(jobs.id, jobStages.jobId),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .where(
      and(
        eq(jobStages.workspaceId, workspace.id),
        inArray(jobStages.jobId, uniqueJobIds),
        isNull(jobStages.archivedAt),
      ),
    )
    .orderBy(asc(jobStages.order));

  const byJob: Record<string, JobStageOption[]> = {};
  for (const { jobId, kind, emailConfig, ...stage } of rows) {
    (byJob[jobId] ??= []).push({
      ...stage,
      kind: effectiveStageKind({ kind, name: stage.name }),
      candidateUpdatesEnabled: normalizeStageEmailConfig(emailConfig).candidateUpdatesEnabled,
    });
  }
  return byJob;
}

export async function getPipelineData(
  requestedJobId: string | undefined,
  {
    search = {},
    view = "board",
    stage,
  }: {
    /** The page's URL params; only the pipeline's filters are read. */
    search?: FilterParams;
    view?: "board" | "list";
    /** The list's stage tab. */
    stage?: string;
  } = {},
): Promise<PipelineData> {
  const { organization: workspace } = await getWorkspaceContext();
  // Restricted roles only see the jobs inside their scope, so the picker, the
  // default job and the applications below all stay inside it.
  const actor = await resolveSearchActor();
  const jobScope = jobScopeSql(actor);
  const jobOptions = await db
    .select({
      id: jobs.id,
      title: jobs.title,
      status: jobs.status,
    })
    .from(jobs)
    .where(
      and(eq(jobs.workspaceId, workspace.id), isNull(jobs.deletedAt), jobScope),
    )
    .orderBy(desc(jobs.createdAt));

  if (jobOptions.length === 0) {
    return { kind: "empty", jobs: [] };
  }

  const requestedJob = requestedJobId
    ? jobOptions.find((job) => job.id === requestedJobId)
    : undefined;
  const defaultJobId =
    requestedJob?.id ?? (await getDefaultPipelineJobId(actor));
  const selectedJob =
    jobOptions.find((job) => job.id === defaultJobId) ?? jobOptions[0];

  const stages = await db
    .select({
      id: jobStages.id,
      name: jobStages.name,
      kind: jobStages.kind,
      color: jobStages.color,
      order: jobStages.order,
      slaDays: jobStages.slaDays,
      emailConfig: jobStages.emailConfig,
    })
    .from(jobStages)
    .where(
      and(
        eq(jobStages.workspaceId, workspace.id),
        eq(jobStages.jobId, selectedJob.id),
        isNull(jobStages.archivedAt),
      ),
    )
    .orderBy(asc(jobStages.order));

  const listStage = stages.some((item) => item.id === stage) ? stage! : ALL_STAGES;
  const keys = view === "list" ? [listStage] : stages.map((item) => item.id);
  const [page, jobTotal, ranking, [teamRow]] = await Promise.all([
    loadPipelinePage(
      actor,
      selectedJob.id,
      pipelineFilter(search),
      keys.map((key) => ({ key, limit: PIPELINE_PAGE_SIZE })),
    ),
    countApplications(actor, selectedJob.id),
    getRankingCounts(actor, selectedJob.id),
    db
      .select({ id: jobHiringTeam.id })
      .from(jobHiringTeam)
      .where(
        and(
          eq(jobHiringTeam.workspaceId, workspace.id),
          eq(jobHiringTeam.jobId, selectedJob.id),
          eq(jobHiringTeam.userId, actor.userId),
        ),
      )
      .limit(1),
  ]);

  return {
    kind: "ready",
    jobs: jobOptions,
    selectedJob,
    onHiringTeam: Boolean(teamRow),
    ...page,
    jobTotal,
    ranking,
    stages: stages.map(({ kind, ...stage }) => ({
      ...stage,
      kind: effectiveStageKind({ kind, name: stage.name }),
      emailConfig: normalizeStageEmailConfig(stage.emailConfig),
    })),
  };
}

/** Every application of the job, whatever the filters say. */
async function countApplications(actor: WorkspaceSearchActor, jobId: string) {
  if (!actorHasPermission(actor, "candidates:view")) return 0;
  const [row] = await db
    .select({ value: count() })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .where(
      and(
        eq(applications.workspaceId, actor.workspaceId),
        eq(applications.jobId, jobId),
        isNull(candidates.deletedAt),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    );
  return row?.value ?? 0;
}

// ── Pipeline summary ────────────────────────────────────────────────────────

export type PipelineSummary = {
  totalActive: number;
  stalledCandidates: number;
  unscored: number;
  byRecommendation: {
    strong_yes: number;
    yes: number;
    maybe: number;
    no: number;
    needs_information: number;
  };
};

/**
 * Return aggregate stats for a job pipeline. Returns null when the job has no
 * active applications, so the card can be hidden without an extra query.
 */
export async function getPipelineSummary(jobId: string): Promise<PipelineSummary | null> {
  const { organization: workspace } = await getWorkspaceContext();
  const actor = await resolveSearchActor();
  if (!(await jobInActorScope(actor, jobId))) return null;

  // Total active applications for this job.
  const [totalsRow] = await db
    .select({ total: count() })
    .from(applications)
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, workspace.id),
        eq(jobs.id, applications.jobId),
        isNull(jobs.deletedAt),
      ),
    )
    .innerJoin(
      candidates,
      and(
        eq(candidates.workspaceId, workspace.id),
        eq(candidates.id, applications.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .where(
      and(
        eq(applications.workspaceId, workspace.id),
        eq(applications.jobId, jobId),
        eq(applications.status, "active"),
      ),
    );

  const totalActive = Number(totalsRow?.total ?? 0);
  if (totalActive === 0) return null;

  // Active applications past their stage's SLA.
  const [stalledRow] = await db
    .select({ stalled: count() })
    .from(applications)
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, workspace.id),
        eq(jobs.id, applications.jobId),
        isNull(jobs.deletedAt),
      ),
    )
    .innerJoin(
      candidates,
      and(
        eq(candidates.workspaceId, workspace.id),
        eq(candidates.id, applications.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(jobStages, eq(jobStages.id, applications.currentStageId))
    .where(
      and(
        eq(applications.workspaceId, workspace.id),
        eq(applications.jobId, jobId),
        overSlaSql(),
        not(quietFollowUpSql(workspace.id)),
      ),
    );

  // Applications without an AI evaluation.
  const scoredSubquery = db
    .select({ applicationId: aiEvaluations.applicationId })
    .from(aiEvaluations)
    .where(eq(aiEvaluations.workspaceId, workspace.id));

  const [unscoredRow] = await db
    .select({ unscored: count() })
    .from(applications)
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, workspace.id),
        eq(jobs.id, applications.jobId),
        isNull(jobs.deletedAt),
      ),
    )
    .innerJoin(
      candidates,
      and(
        eq(candidates.workspaceId, workspace.id),
        eq(candidates.id, applications.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .where(
      and(
        eq(applications.workspaceId, workspace.id),
        eq(applications.jobId, jobId),
        eq(applications.status, "active"),
        notInArray(applications.id, scoredSubquery),
      ),
    );

  // Recommendation breakdown from AI evaluations for this job. Blind feedback:
  // what a panelist may not see on an application is not counted for them either.
  const hidden = [...(await hiddenScoreApplicationIds(actor))];
  const recRows = await db
    .select({
      recommendation: aiEvaluations.recommendation,
      cnt: count(),
    })
    .from(aiEvaluations)
    .innerJoin(
      applications,
      and(
        eq(applications.workspaceId, workspace.id),
        eq(applications.id, aiEvaluations.applicationId),
        eq(applications.jobId, jobId),
        eq(applications.status, "active"),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, workspace.id),
        eq(jobs.id, applications.jobId),
        isNull(jobs.deletedAt),
      ),
    )
    .innerJoin(
      candidates,
      and(
        eq(candidates.workspaceId, workspace.id),
        eq(candidates.id, applications.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .where(
      and(
        eq(aiEvaluations.workspaceId, workspace.id),
        hidden.length ? notInArray(aiEvaluations.applicationId, hidden) : undefined,
      ),
    )
    .groupBy(aiEvaluations.recommendation);

  const byRec: PipelineSummary["byRecommendation"] = {
    strong_yes: 0,
    yes: 0,
    maybe: 0,
    no: 0,
    needs_information: 0,
  };
  for (const row of recRows) {
    const key = row.recommendation as keyof typeof byRec;
    if (key in byRec) {
      byRec[key] = Number(row.cnt);
    }
  }

  return {
    totalActive,
    stalledCandidates: Number(stalledRow?.stalled ?? 0),
    unscored: Number(unscoredRow?.unscored ?? 0),
    byRecommendation: byRec,
  };
}
