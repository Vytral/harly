import "server-only";

import { and, desc, eq, inArray, isNull } from "drizzle-orm";

import {
  aiEvaluations,
  applications,
  candidates,
  db,
  evaluationRubrics,
  jobStages,
  jobs,
  workspaceSettings,
} from "@harly/db";

import { listJobOptions } from "@/features/jobs/data";
import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { resolveSearchActor } from "@/features/search/workspace-search";
import {
  requireApplicationPermission,
  requireJobPermission,
  requirePermission,
} from "@/features/workspaces/permissions-server";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { verdictModelInput } from "@/lib/ai/surfaces/score-candidate";
import type { Recommendation, Verdict } from "@/lib/evaluation/projection";
import type { SupportReason } from "@/lib/evaluation/support";
import { enforceRateLimit } from "@/server/api/ratelimit";

import { CriteriaError, getCriteria, getCriteriaDiff, getCriteriaVersion, getPublishImpact } from "../criteria";
import { evaluateApplication, loadEvaluationMaterial } from "../evaluate";
import { getPublishedRubric } from "../service";

/**
 * What the criteria editor reads besides the lifecycle in `criteria.ts`. Every
 * function checks permission and job scope itself.
 */

/** Most applications one preview run offers, and how many the AI may judge. */
export const PREVIEW_LIMIT = 10;
export const PREVIEW_AI_LIMIT = 5;
export const SAMPLE_TEXT_LIMIT = 12_000;

export type PreviewApplication = {
  applicationId: string;
  name: string;
  status: "active" | "hired" | "rejected" | "withdrawn";
  stage: string | null;
  score: number | null;
  /** Coverage of the stored score; null when it was not made on criteria. */
  coverage: number | null;
  version: number | null;
};

export async function listPreviewApplications(jobId: string): Promise<PreviewApplication[]> {
  const { organization, user } = await requireJobPermission("jobs:edit", jobId);
  await requireJobPermission("candidates:view", jobId);
  const rows = await db
    .select({
      applicationId: applications.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      status: applications.status,
      stage: jobStages.name,
      stageKind: jobStages.kind,
      score: aiEvaluations.score,
      coverage: aiEvaluations.evidenceCoverage,
      version: evaluationRubrics.version,
    })
    .from(applications)
    .innerJoin(candidates, and(eq(candidates.id, applications.candidateId), isNull(candidates.deletedAt)))
    .leftJoin(jobStages, eq(jobStages.id, applications.currentStageId))
    .leftJoin(aiEvaluations, eq(aiEvaluations.applicationId, applications.id))
    .leftJoin(evaluationRubrics, eq(evaluationRubrics.id, aiEvaluations.rubricId))
    .where(and(eq(applications.workspaceId, organization.id), eq(applications.jobId, jobId)))
    .orderBy(desc(applications.appliedAt), desc(aiEvaluations.updatedAt))
    .limit(200);
  const latest = [...new Map(rows.reverse().map((row) => [row.applicationId, row])).values()].reverse();

  // A mix of outcomes first, so a change that moves good and bad alike shows.
  const chosen = new Set([
    ...latest.filter((row) => row.status === "hired").slice(0, 3),
    ...latest.filter((row) => row.stageKind === "interview").slice(0, 3),
    ...latest.filter((row) => row.status === "rejected").slice(0, 2),
  ]);
  for (const row of latest) {
    if (chosen.size >= PREVIEW_LIMIT) break;
    chosen.add(row);
  }
  const picked = [...chosen].slice(0, PREVIEW_LIMIT);
  const hidden = await previewHidden(organization.id, user.id, picked.map((row) => row.applicationId));
  return picked.map((row) => ({
    applicationId: row.applicationId,
    name: `${row.firstName} ${row.lastName}`.trim(),
    status: row.status,
    stage: row.stage,
    score: hidden.has(row.applicationId) ? null : row.score,
    coverage: row.version === null || hidden.has(row.applicationId) ? null : row.coverage,
    version: row.version,
  }));
}

/** Strict blind review applies to the people who edit criteria too. */
async function previewHidden(workspaceId: string, userId: string, applicationIds: string[]) {
  const { permissions } = await resolveSearchActor();
  return hiddenScoreApplicationIds({ workspaceId, userId, permissions }, applicationIds);
}

export type PreviewTarget = { applicationId: string } | { sampleText: string };

export type PreviewVerdict = {
  key: string;
  label: string;
  status: Verdict["status"];
  quote: string | null;
  source: Verdict["source"];
  missing: string | null;
  /** Why a quote the engine offered did not count. */
  discarded: { quote: string | null; reason: SupportReason | "not_in_material" } | null;
};

export type PreviewResult = {
  score: number | null;
  coverage: number;
  recommendation: Recommendation;
  engine: "ai" | "rules";
  aiFellBack: boolean;
  aiLimitReached: boolean;
  verdicts: PreviewVerdict[];
};

/** The draft, or the published version when there is none. */
async function previewedCriteria(jobId: string) {
  const state = await getCriteria(jobId);
  if (state.draft) return { rubricId: state.draft.rubricId, criteria: state.draft.criteria };
  if (!state.published) throw new CriteriaError("no_draft");
  const version = await getCriteriaVersion(jobId, state.published.rubricId);
  return { rubricId: version.rubricId, criteria: version.criteria };
}

/** Evaluates one application, or made-up text, and stores nothing. */
export async function previewEvaluation(
  jobId: string,
  target: PreviewTarget,
  engine: "rules" | "ai",
): Promise<PreviewResult> {
  const { organization, user } = await requireJobPermission("jobs:edit", jobId);
  if ("applicationId" in target) {
    await requireApplicationPermission("candidates:view", target.applicationId);
    const hidden = await previewHidden(organization.id, user.id, [target.applicationId]);
    if (hidden.size > 0) throw new CriteriaError("forbidden");
  }
  if (engine === "ai") {
    await enforceRateLimit(`ai:criteria-preview:${user.id}`, { limit: 20, windowMs: 10 * 60_000 });
  }
  const { rubricId, criteria } = await previewedCriteria(jobId);
  const outcome = await evaluateApplication({
    workspaceId: organization.id,
    applicationId: "applicationId" in target ? target.applicationId : "sample",
    sample:
      "sampleText" in target
        ? { jobId, resumeText: target.sampleText.slice(0, SAMPLE_TEXT_LIMIT) }
        : undefined,
    actor: { id: user.id, email: user.email },
    trigger: "preview",
    engine,
    rubricId,
  });
  if (!outcome || outcome.jobId !== jobId || !outcome.verdicts) throw new CriteriaError("not_found");
  const labels = new Map(criteria.map((item) => [item.key, item.label]));
  return {
    score: outcome.score,
    coverage: outcome.coverage ?? 0,
    recommendation: outcome.recommendation,
    engine: outcome.source,
    aiFellBack: outcome.aiFellBack,
    aiLimitReached: outcome.aiLimitReached,
    verdicts: outcome.verdicts.map((verdict) => {
      const support = verdict.support;
      const dropped = support && !verdict.quote ? support : null;
      return {
        key: verdict.key,
        label: labels.get(verdict.key) ?? verdict.key,
        status: verdict.status,
        quote: verdict.quote,
        source: verdict.source,
        missing: verdict.missing,
        discarded: dropped
          ? { quote: dropped.quote, reason: dropped.reason }
          : verdict.quoteVerified === false
            ? { quote: null, reason: "not_in_material" as const }
            : null,
      };
    }),
  };
}

export type ModelInput = {
  /** False when no provider is configured: nothing is sent at all. */
  aiConfigured: boolean;
  provider: string | null;
  modelId: string | null;
  anonymized: boolean;
  instructions: string;
  prompts: string[];
};

/** Exactly what the provider would receive for one application or a sample. */
export async function getModelInput(jobId: string, target: PreviewTarget): Promise<ModelInput> {
  const { organization } = await requireJobPermission("jobs:view", jobId);
  if ("applicationId" in target) {
    await requireApplicationPermission("candidates:view", target.applicationId);
  }
  const material = await loadEvaluationMaterial({
    workspaceId: organization.id,
    applicationId: "applicationId" in target ? target.applicationId : "sample",
    sample:
      "sampleText" in target
        ? { jobId, resumeText: target.sampleText.slice(0, SAMPLE_TEXT_LIMIT) }
        : undefined,
  });
  if (!material || material.row.jobId !== jobId) throw new CriteriaError("not_found");

  const config = await getWorkspaceAiConfig(organization.id);
  const [settings] = await db
    .select({ anonymize: workspaceSettings.aiResumeAnonymization })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, organization.id))
    .limit(1);
  const anonymized = config ? config.resumeAnonymization : Boolean(settings?.anonymize);
  // Loaded as an evaluation loads it: the draft, or the published version.
  const { draft } = await getCriteria(jobId);
  const rubric = await getPublishedRubric(organization.id, jobId, { rubricId: draft?.rubricId });
  const input = verdictModelInput(
    { resumeAnonymization: anonymized },
    material.scoreInput,
    (rubric?.criteria ?? []).filter((item) => item.assessedIn !== "interview"),
  );
  return {
    aiConfigured: Boolean(config),
    provider: config?.provider ?? null,
    modelId: config?.modelId ?? null,
    anonymized,
    ...input,
  };
}

export type CopySource = { jobId: string; title: string; version: number };

/** Other jobs this member can see whose criteria are published. */
export async function listCopySources(jobId: string): Promise<CopySource[]> {
  const { organization } = await requireJobPermission("jobs:edit", jobId);
  await requirePermission("jobs:view");
  const visible = (await listJobOptions()).filter((job) => job.id !== jobId);
  if (visible.length === 0) return [];
  const published = await db
    .select({ jobId: evaluationRubrics.jobId, version: evaluationRubrics.version })
    .from(evaluationRubrics)
    .innerJoin(jobs, eq(jobs.id, evaluationRubrics.jobId))
    .where(
      and(
        eq(evaluationRubrics.workspaceId, organization.id),
        eq(evaluationRubrics.status, "published"),
        inArray(evaluationRubrics.jobId, visible.map((job) => job.id)),
      ),
    );
  const versions = new Map(published.map((row) => [row.jobId, row.version]));
  return visible.flatMap((job) => {
    const version = versions.get(job.id);
    return version ? [{ jobId: job.id, title: job.title, version }] : [];
  });
}

/** Another job's published criteria, to put in this draft. Nothing is stored. */
export async function copyableCriteria(jobId: string, sourceJobId: string) {
  await requireJobPermission("jobs:edit", jobId);
  const state = await getCriteria(sourceJobId);
  if (!state.published) throw new CriteriaError("not_found");
  const source = await getCriteriaVersion(sourceJobId, state.published.rubricId);
  // Application questions belong to one job.
  return source.criteria.map((item) => ({ ...item, questionKey: null }));
}

/** What publishing the draft would change, and who it would leave behind. */
export async function getPublishReview(jobId: string) {
  const [diff, impact] = await Promise.all([getCriteriaDiff(jobId), getPublishImpact(jobId)]);
  return { diff, impact };
}

/** What a version changed against the one before it. */
export async function getVersionChanges(jobId: string, rubricId: string) {
  const state = await getCriteria(jobId);
  const index = state.versions.findIndex((item) => item.rubricId === rubricId);
  const previous = state.versions[index + 1];
  const version = await getCriteriaVersion(jobId, rubricId);
  return {
    criteria: version.criteria,
    diff: previous
      ? await getCriteriaDiff(jobId, { fromRubricId: previous.rubricId, toRubricId: rubricId })
      : null,
  };
}
