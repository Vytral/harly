import "server-only";

import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  max,
  notInArray,
  sql,
} from "drizzle-orm";

import { db } from "@harly/db";
import {
  activityEvents,
  aiEvaluations,
  applications,
  applicationStageHistory,
  applicationStatusForStage,
  candidateReferrals,
  candidates,
  effectiveStageKind,
  interviews,
  jobHiringTeam,
  jobs,
  jobStages,
  offers,
  user as authUsers,
  type StageKind,
} from "@harly/db";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { effectiveSlaDays } from "@/features/pipeline/sla";
import { overSlaSql } from "@/features/pipeline/sla-sql";
import type { JobStageOption } from "@/features/pipeline/stage-options";
import { candidateAvatarFallbackSrcs } from "@/lib/candidate-avatar";
import { getWorkspaceGravatarEnabled } from "@/lib/gravatar";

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
  evaluationSource: "ai" | "rules" | null;
  evaluationEngineVersion: string | null;
  aiRecommendation: "strong_yes" | "yes" | "maybe" | "no" | null;
  aiSummary: string | null;
  aiUsedResume: boolean | null;
  isFeaturedReferral: boolean;
  /** An offer on this application was accepted: it may be hired (step gate). */
  hasAcceptedOffer: boolean;
  /** The next scheduled interview that has not started yet. */
  nextInterviewAt: string | null;
  /** A scheduled interview has ended and nobody recorded its outcome. */
  interviewNeedsOutcome: boolean;
  /** Newest activity on the application. */
  lastActivityAt: string | null;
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
      applications: PipelineApplication[];
      /** The viewer is on the selected job's hiring team ("My candidates" includes its unowned applications). */
      onHiringTeam: boolean;
    };

/**
 * Last stage move per application of one job. Scoped to the job so the
 * aggregate never walks the whole workspace history.
 */
function latestStageMoveForJob(workspaceId: string, jobId: string) {
  return db
    .select({
      applicationId: applicationStageHistory.applicationId,
      createdAt: max(applicationStageHistory.createdAt).as(
        "last_stage_moved_at",
      ),
    })
    .from(applicationStageHistory)
    .innerJoin(
      applications,
      and(
        eq(applications.workspaceId, applicationStageHistory.workspaceId),
        eq(applications.id, applicationStageHistory.applicationId),
      ),
    )
    .where(
      and(
        eq(applicationStageHistory.workspaceId, workspaceId),
        eq(applications.jobId, jobId),
      ),
    )
    .groupBy(applicationStageHistory.applicationId)
    .as("latest_stage_move");
}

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

  const latestStageMove = latestStageMoveForJob(workspace.id, selectedJob.id);

  const [stages, jobApplications] = await Promise.all([
    db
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
      .orderBy(asc(jobStages.order)),
    db
      .select({
        id: applications.id,
        workspaceId: applications.workspaceId,
        jobId: applications.jobId,
        jobTitle: jobs.title,
        candidateId: candidates.id,
        currentStageId: applications.currentStageId,
        pipelineOrder: applications.pipelineOrder,
        candidateFirstName: candidates.firstName,
        candidateLastName: candidates.lastName,
        candidateEmail: candidates.email,
        candidateHeadline: candidates.headline,
        candidateAvatarUrl: candidates.avatarUrl,
        candidateGithubUrl: candidates.githubUrl,
        source: applications.source,
        status: applications.status,
        appliedAt: applications.appliedAt,
        createdAt: applications.createdAt,
        lastStageMovedAt: latestStageMove.createdAt,
        ownerId: applications.ownerId,
        ownerName: authUsers.name,
        ownerImage: authUsers.image,
        aiScore: aiEvaluations.score,
        evaluationSource: aiEvaluations.source,
        evaluationEngineVersion: aiEvaluations.engineVersion,
        aiRecommendation: aiEvaluations.recommendation,
        aiSummary: aiEvaluations.summary,
        aiUsedResume: aiEvaluations.usedResume,
        hasAcceptedOffer: sql<boolean>`exists (
          select 1 from ${offers}
          where ${offers.workspaceId} = ${workspace.id}
            and ${offers.applicationId} = ${applications.id}
            and ${offers.status} = 'accepted'
        )`,
      })
      .from(applications)
      .innerJoin(
        candidates,
        and(
          eq(candidates.workspaceId, workspace.id),
          eq(candidates.id, applications.candidateId),
          // Trashed candidates leave the board until they are restored.
          isNull(candidates.deletedAt),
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
      .leftJoin(latestStageMove, eq(latestStageMove.applicationId, applications.id))
      .leftJoin(authUsers, eq(authUsers.id, applications.ownerId))
      .leftJoin(
        aiEvaluations,
        and(
          eq(aiEvaluations.workspaceId, workspace.id),
          eq(aiEvaluations.applicationId, applications.id),
        ),
      )
      .where(
        and(
          eq(applications.workspaceId, workspace.id),
          eq(applications.jobId, selectedJob.id),
        ),
      )
      .orderBy(asc(applications.pipelineOrder), desc(applications.appliedAt)),
  ]);

  // Next interview, interviews waiting for an outcome and the last activity,
  // one grouped query each for the job's applications.
  const applicationIds = jobApplications.map((application) => application.id);
  const [interviewRows, activityRows] = applicationIds.length
    ? await Promise.all([
        db
          .select({
            applicationId: interviews.applicationId,
            nextAt: sql<Date | null>`min(${interviews.scheduledAt}) filter (where ${interviews.scheduledAt} > now())`.mapWith(
              (value: string | Date | null) => (value === null ? null : new Date(value)),
            ),
            needsOutcome: sql<boolean>`bool_or(${interviews.scheduledAt} + make_interval(mins => ${interviews.durationMins}) <= now())`,
          })
          .from(interviews)
          .where(
            and(
              eq(interviews.workspaceId, workspace.id),
              inArray(interviews.applicationId, applicationIds),
              eq(interviews.status, "scheduled"),
            ),
          )
          .groupBy(interviews.applicationId),
        db
          .select({
            applicationId: activityEvents.entityId,
            lastAt: max(activityEvents.createdAt),
          })
          .from(activityEvents)
          .where(
            and(
              eq(activityEvents.workspaceId, workspace.id),
              eq(activityEvents.entityType, "application"),
              inArray(activityEvents.entityId, applicationIds),
            ),
          )
          .groupBy(activityEvents.entityId),
      ])
    : [[], []];
  const interviewByApplication = new Map(interviewRows.map((row) => [row.applicationId, row]));
  const lastActivityByApplication = new Map(
    activityRows.map((row) => [row.applicationId, row.lastAt]),
  );

  const candidateIds = Array.from(new Set(jobApplications.map((a) => a.candidateId)));
  const featuredReferralRows = candidateIds.length
    ? await db
        .select({ candidateId: candidateReferrals.candidateId })
        .from(candidateReferrals)
        .where(
          and(
            eq(candidateReferrals.workspaceId, workspace.id),
            eq(candidateReferrals.featured, true),
            inArray(candidateReferrals.candidateId, candidateIds),
          ),
        )
        .groupBy(candidateReferrals.candidateId)
    : [];
  const featuredReferralCandidateIds = new Set(
    featuredReferralRows.map((row) => row.candidateId),
  );
  const gravatarEnabled = await getWorkspaceGravatarEnabled(workspace.id);
  const stageSla = new Map(stages.map((stage) => [stage.id, stage.slaDays]));
  const [teamRow] = await db
    .select({ id: jobHiringTeam.id })
    .from(jobHiringTeam)
    .where(
      and(
        eq(jobHiringTeam.workspaceId, workspace.id),
        eq(jobHiringTeam.jobId, selectedJob.id),
        eq(jobHiringTeam.userId, actor.userId),
      ),
    )
    .limit(1);

  return {
    kind: "ready",
    jobs: jobOptions,
    selectedJob,
    onHiringTeam: Boolean(teamRow),
    applications: jobApplications.map(({ candidateGithubUrl, ...application }) => ({
      ...application,
      isFeaturedReferral: featuredReferralCandidateIds.has(application.candidateId),
      slaDays: effectiveSlaDays(stageSla.get(application.currentStageId)),
      evaluationSource:
        application.evaluationSource === "rules"
          ? "rules"
          : application.evaluationSource
            ? "ai"
            : null,
      candidateAvatarFallbackSrcs: candidateAvatarFallbackSrcs(
        application.candidateEmail,
        candidateGithubUrl,
        { gravatarEnabled },
      ),
      appliedAt: application.appliedAt.toISOString(),
      createdAt: application.createdAt.toISOString(),
      lastStageMovedAt: application.lastStageMovedAt
        ? new Date(application.lastStageMovedAt).toISOString()
        : null,
      nextInterviewAt: interviewByApplication.get(application.id)?.nextAt?.toISOString() ?? null,
      interviewNeedsOutcome: interviewByApplication.get(application.id)?.needsOutcome === true,
      lastActivityAt: (() => {
        const at = lastActivityByApplication.get(application.id);
        return at ? new Date(at).toISOString() : null;
      })(),
    })),
    stages: stages.map(({ kind, ...stage }) => ({
      ...stage,
      kind: effectiveStageKind({ kind, name: stage.name }),
      emailConfig: normalizeStageEmailConfig(stage.emailConfig),
    })),
  };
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

  // Recommendation breakdown from AI evaluations for this job.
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
    .where(eq(aiEvaluations.workspaceId, workspace.id))
    .groupBy(aiEvaluations.recommendation);

  const byRec: PipelineSummary["byRecommendation"] = {
    strong_yes: 0,
    yes: 0,
    maybe: 0,
    no: 0,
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
