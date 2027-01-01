import "server-only";

import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";

import {
  applications,
  candidateFiles,
  candidates,
  db,
  evaluationCriteria,
  evaluationRubrics,
  interviewInvitations,
  interviewKits,
  interviewTemplates,
  interviews,
  jobStages,
  jobs,
} from "@harly/db";

import { hiddenScoreApplicationIds } from "@/features/evaluations/blind";
import { privateTextMatcher } from "@/features/evaluations/private-text";
import { loadRubricCriteria } from "@/features/evaluations/published-criteria";
import {
  assessedInInterview,
  loadScorecardCriteria,
  type ScorecardCriteria,
} from "@/features/evaluations/scorecard-criteria";
import { loadEvaluationDetails } from "@/features/evaluations/view";
import type { InterviewMode, InterviewType } from "@/features/interviews/shared";
import { assertMayGiveFeedback, findOwnScorecard } from "@/features/scorecards/service";
import { jobScopeSql } from "@/features/search/scope";
import { resolveActorAccess } from "@/features/workspaces/actor-access";
import { getMemberPermissions } from "@/features/workspaces/member-permissions";
import {
  requireInterviewPermission,
  requireJobPermission,
} from "@/features/workspaces/permissions-server";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { suggestQuestionsWithAI } from "@/lib/ai/surfaces/suggest-questions";
import { logAuditEvent } from "@/lib/audit-log";
import { isUuid } from "@/lib/is-uuid";
import { lintQuestion } from "@/lib/evaluation/question-lint";
import { enforceRateLimit } from "@/server/api/ratelimit";
import { seesPrivateCriteria } from "@/features/workspaces/connection-view";

import { itemsForType, kitInputSchema, type Kit, type KitInput, type KitItem } from "./model";
import { findKit } from "./pin";

/**
 * Interview kits of a job: which criteria each interview covers and what to
 * ask. Staff only; nothing here is read by any candidate-facing surface. Every
 * function checks permission and job scope itself.
 */

export type KitErrorCode = "not_found" | "invalid" | "conflict" | "no_criteria" | "not_configured";

export class KitError extends Error {
  constructor(readonly code: KitErrorCode) {
    super(`interview kit: ${code}`);
    this.name = "KitError";
  }
}

export type KitCriterion = {
  key: string;
  label: string;
  type: string;
  isPrivate: boolean;
  guidance: string | null;
};

export type KitEditorState = {
  /** The published criteria version; null while nothing is published. */
  version: number | null;
  criteria: KitCriterion[];
  stages: Array<{ id: string; name: string }>;
  types: Array<{ id: string; name: string }>;
  kits: Array<Kit & { version: number | null }>;
  /** Questions on non-private criteria that repeat private wording. */
  revealing: string[];
};

async function publishedCriteria(workspaceId: string, jobId: string) {
  const [rubric] = await db
    .select({ id: evaluationRubrics.id, version: evaluationRubrics.version })
    .from(evaluationRubrics)
    .where(
      and(
        eq(evaluationRubrics.workspaceId, workspaceId),
        eq(evaluationRubrics.jobId, jobId),
        eq(evaluationRubrics.status, "published"),
      ),
    )
    .orderBy(desc(evaluationRubrics.version))
    .limit(1);
  if (!rubric) return null;
  const criteria = (await loadRubricCriteria([rubric.id])).get(rubric.id)!.filter(assessedInInterview);
  return { ...rubric, criteria };
}

function toKit(row: typeof interviewKits.$inferSelect): Kit {
  return {
    stageId: row.stageId,
    intro: row.intro ?? "",
    items: row.items as KitItem[],
    updatedAt: row.updatedAt.toISOString(),
  };
}

function liveTypes(workspaceId: string) {
  return db
    .select({ id: interviewTemplates.id, name: interviewTemplates.name })
    .from(interviewTemplates)
    .where(and(eq(interviewTemplates.workspaceId, workspaceId), isNull(interviewTemplates.archivedAt)))
    .orderBy(asc(interviewTemplates.name));
}

function jobStageRows(workspaceId: string, jobId: string) {
  return db
    .select({ id: jobStages.id, name: jobStages.name })
    .from(jobStages)
    .where(
      and(eq(jobStages.workspaceId, workspaceId), eq(jobStages.jobId, jobId), isNull(jobStages.archivedAt)),
    )
    .orderBy(asc(jobStages.order));
}

export async function getKitEditor(jobId: string): Promise<KitEditorState> {
  const context = await requireJobPermission("jobs:view", jobId);
  const workspaceId = context.organization.id;
  const [published, rows, stages, types] = await Promise.all([
    publishedCriteria(workspaceId, jobId),
    db
      .select()
      .from(interviewKits)
      .where(and(eq(interviewKits.workspaceId, workspaceId), eq(interviewKits.jobId, jobId))),
    jobStageRows(workspaceId, jobId),
    liveTypes(workspaceId),
  ]);
  const kits = rows.map(toKit);
  const pins = [...new Set(kits.flatMap((kit) => kit.items.map((item) => item.rubricId)))];
  const versions = pins.length
    ? await db
        .select({ id: evaluationRubrics.id, version: evaluationRubrics.version })
        .from(evaluationRubrics)
        .where(and(eq(evaluationRubrics.workspaceId, workspaceId), inArray(evaluationRubrics.id, pins)))
    : [];

  const repeats = await privateTextMatcher(workspaceId, [jobId]);
  const privateKeys = new Set(published?.criteria.filter((c) => c.isPrivate).map((c) => c.key));
  const open = kits.flatMap((kit) => [
    kit.intro,
    ...kit.items.filter((item) => !privateKeys.has(item.criterionKey)).flatMap((item) => item.questions),
  ]);

  return {
    version: published?.version ?? null,
    criteria: (published?.criteria ?? []).map((criterion) => ({
      key: criterion.key,
      label: criterion.label,
      type: criterion.type,
      isPrivate: criterion.isPrivate ?? false,
      guidance: criterion.description ?? null,
    })),
    stages,
    types,
    kits: kits.map((kit) => ({
      ...kit,
      version: versions.find((row) => row.id === kit.items[0]?.rubricId)?.version ?? null,
    })),
    revealing: [...new Set(open.filter((text) => text && repeats(text)))],
  };
}

const stageMatches = (stageId: string | null) =>
  stageId ? eq(interviewKits.stageId, stageId) : isNull(interviewKits.stageId);

/**
 * Creates or replaces the kit of one stage (or the job's default) and pins it to
 * the published criteria version.
 */
export async function saveKit(jobId: string, input: KitInput): Promise<{ updatedAt: string }> {
  const context = await requireJobPermission("jobs:edit", jobId);
  const workspaceId = context.organization.id;
  const parsed = kitInputSchema.safeParse(input);
  if (!parsed.success) throw new KitError("invalid");
  const { stageId, intro, items, expectedUpdatedAt } = parsed.data;

  const [published, stages, types] = await Promise.all([
    publishedCriteria(workspaceId, jobId),
    jobStageRows(workspaceId, jobId),
    liveTypes(workspaceId),
  ]);
  if (stageId && !stages.some((stage) => stage.id === stageId)) throw new KitError("not_found");
  if (items.length && !published) throw new KitError("no_criteria");
  const keys = new Set(published?.criteria.map((criterion) => criterion.key));
  if (items.some((item) => !keys.has(item.criterionKey))) throw new KitError("invalid");
  const known = new Set(types.map((type) => type.id));
  if (items.some((item) => item.interviewTypeIds.some((id) => !known.has(id)))) throw new KitError("invalid");

  const values = {
    name: stages.find((stage) => stage.id === stageId)?.name ?? "",
    intro: intro || null,
    items: items.map((item) => ({ ...item, rubricId: published!.id })),
    updatedById: context.user.id,
  };
  const saved = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`kit:${workspaceId}:${jobId}`}, 0))`,
    );
    const [existing] = await tx
      .select()
      .from(interviewKits)
      .where(
        and(eq(interviewKits.workspaceId, workspaceId), eq(interviewKits.jobId, jobId), stageMatches(stageId)),
      );
    if ((existing?.updatedAt.toISOString() ?? null) !== expectedUpdatedAt) throw new KitError("conflict");
    const [row] = existing
      ? await tx
          .update(interviewKits)
          .set({ ...values, updatedAt: new Date() })
          .where(eq(interviewKits.id, existing.id))
          .returning()
      : await tx.insert(interviewKits).values({ workspaceId, jobId, stageId, ...values }).returning();
    return row!;
  });
  await audit(context, jobId, "interview_kit.saved", { stageId, criteria: items.length });
  return { updatedAt: saved.updatedAt.toISOString() };
}

export async function deleteKit(jobId: string, stageId: string | null): Promise<void> {
  const context = await requireJobPermission("jobs:edit", jobId);
  if (stageId && !isUuid(stageId)) throw new KitError("not_found");
  const removed = await db
    .delete(interviewKits)
    .where(
      and(
        eq(interviewKits.workspaceId, context.organization.id),
        eq(interviewKits.jobId, jobId),
        stageMatches(stageId),
      ),
    )
    .returning({ id: interviewKits.id });
  if (removed.length) await audit(context, jobId, "interview_kit.deleted", { stageId });
}

function audit(
  context: Awaited<ReturnType<typeof requireJobPermission>>,
  jobId: string,
  action: string,
  metadata: Record<string, unknown>,
) {
  return logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action,
    resourceType: "job",
    resourceId: jobId,
    severity: "info",
    metadata,
  });
}

/** Never suggest a question for, or one that is, something legally delicate. */
const suggestible = (text: string) => lintQuestion(text).length === 0;

/**
 * Questions the team already wrote in other kits for a criterion of the same
 * name, limited to jobs this member can open.
 */
export async function librarySuggestions(jobId: string): Promise<Record<string, string[]>> {
  const context = await requireJobPermission("jobs:edit", jobId);
  const workspaceId = context.organization.id;
  const actor = await resolveActorAccess(workspaceId, context.user.id);
  const published = await publishedCriteria(workspaceId, jobId);
  if (!actor || !published) return {};
  const rows = await db
    .select({ items: interviewKits.items })
    .from(interviewKits)
    .innerJoin(jobs, eq(jobs.id, interviewKits.jobId))
    .where(
      and(
        eq(interviewKits.workspaceId, workspaceId),
        ne(interviewKits.jobId, jobId),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .orderBy(desc(interviewKits.updatedAt))
    .limit(200);
  const items = rows.flatMap((row) => row.items as KitItem[]);
  const rubricIds = [...new Set(items.map((item) => item.rubricId))];
  const criteria = rubricIds.length
    ? await db
        .select({
          rubricId: evaluationCriteria.rubricId,
          key: evaluationCriteria.key,
          label: evaluationCriteria.label,
        })
        .from(evaluationCriteria)
        .where(inArray(evaluationCriteria.rubricId, rubricIds))
    : [];
  const named = (label: string) => label.trim().toLocaleLowerCase();
  const labelOf = new Map(criteria.map((c) => [`${c.rubricId}:${c.key}`, named(c.label)]));

  return Object.fromEntries(
    published.criteria.filter((criterion) => suggestible(criterion.label)).map((criterion) => {
      const questions = items
        .filter((item) => labelOf.get(`${item.rubricId}:${item.criterionKey}`) === named(criterion.label))
        .flatMap((item) => item.questions)
        .filter(suggestible);
      return [criterion.key, [...new Set(questions)].slice(0, 8)];
    }),
  );
}

/** Proposals only: nothing is stored until a person adds one and saves. */
export async function aiSuggestions(jobId: string): Promise<Record<string, string[]>> {
  const context = await requireJobPermission("jobs:edit", jobId);
  const workspaceId = context.organization.id;
  const config = await getWorkspaceAiConfig(workspaceId);
  if (!config) throw new KitError("not_configured");
  const published = await publishedCriteria(workspaceId, jobId);
  const criteria = (published?.criteria ?? []).filter((criterion) => suggestible(criterion.label));
  if (!criteria.length) throw new KitError("no_criteria");
  await enforceRateLimit(`ai:suggest-questions:${context.user.id}`, { limit: 10, windowMs: 10 * 60_000 });
  const [job] = await db
    .select({ title: jobs.title })
    .from(jobs)
    .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.id, jobId)));
  const proposed = await suggestQuestionsWithAI(config, {
    title: job!.title,
    criteria: criteria.map((c) => ({ key: c.key, label: c.label, guidance: c.description ?? null })),
    workspaceId,
    userId: context.user.id,
    jobId,
  });
  const keys = new Set(criteria.map((criterion) => criterion.key));
  return Object.fromEntries(
    proposed
      .filter((entry) => keys.has(entry.key))
      .map((entry) => [entry.key, entry.questions.map((q) => q.trim()).filter((q) => q && suggestible(q)).slice(0, 5)]),
  );
}

export type InterviewKitView = {
  interview: {
    id: string;
    title: string | null;
    type: InterviewType;
    mode: InterviewMode;
    status: "scheduled" | "completed" | "canceled" | "no_show";
    scheduledAt: string;
    durationMins: number;
  };
  workspaceId: string;
  applicationId: string;
  candidate: { id: string; name: string };
  job: { id: string; title: string };
  stageId: string;
  /** May write a scorecard; otherwise the kit is read-only. */
  mayGiveFeedback: boolean;
  myFeedback: { rating: "strong" | "mixed" | "weak"; comment: string | null } | null;
  intro: string;
  /** A kit was written; without one, the criteria are listed with no questions. */
  hasKit: boolean;
  /** Criteria this interview covers, in kit order. */
  items: Array<{
    key: string;
    questions: string[];
    minutes: number | null;
    /** The application gave no evidence. Empty for anyone blind feedback holds back. */
    gap: boolean;
  }>;
  criteria: ScorecardCriteria | null;
  resume: { url: string; name: string; type: string | null } | null;
};

/**
 * What one interview's kit shows one member. It never reads the score, the
 * recommendation or anyone else's scorecard.
 */
export async function loadInterviewKit(interviewId: string): Promise<InterviewKitView | null> {
  if (!isUuid(interviewId)) return null;
  const context = await requireInterviewPermission("candidates:view", interviewId);
  const workspaceId = context.organization.id;
  const userId = context.user.id;
  const [row] = await db
    .select({
      interview: interviews,
      stageId: applications.currentStageId,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      jobTitle: jobs.title,
      jobTypeId: jobs.interviewTemplateId,
      stageTypeId: jobStages.interviewTemplateId,
    })
    .from(interviews)
    .innerJoin(applications, eq(applications.id, interviews.applicationId))
    .innerJoin(candidates, eq(candidates.id, interviews.candidateId))
    .innerJoin(jobs, eq(jobs.id, interviews.jobId))
    .innerJoin(jobStages, eq(jobStages.id, applications.currentStageId))
    .where(and(eq(interviews.workspaceId, workspaceId), eq(interviews.id, interviewId)));
  if (!row) return null;
  const { interview, stageId } = row;
  const jobId = interview.jobId;
  const applicationId = interview.applicationId;
  const permissions = await getMemberPermissions(workspaceId, userId);
  const seesPrivate = seesPrivateCriteria(permissions);

  const [kitRow, own, [invitation], [file], mayGiveFeedback] = await Promise.all([
    findKit({ workspaceId, jobId, stageId }),
    findOwnScorecard(db, { workspaceId, applicationId, userId, interviewId, stageId }),
    db
      .select({ templateId: interviewInvitations.templateId })
      .from(interviewInvitations)
      .where(
        and(
          eq(interviewInvitations.workspaceId, workspaceId),
          eq(interviewInvitations.interviewId, interviewId),
        ),
      )
      .limit(1),
    db
      .select()
      .from(candidateFiles)
      .where(
        and(eq(candidateFiles.workspaceId, workspaceId), eq(candidateFiles.candidateId, interview.candidateId)),
      )
      .orderBy(desc(candidateFiles.createdAt))
      .limit(1),
    assertMayGiveFeedback({ workspaceId, userId, applicationId, jobId }).then(
      () => true,
      () => false,
    ),
  ]);
  const kit = kitRow ? toKit(kitRow) : null;

  const pinned = own?.rubricId ?? kit?.items[0]?.rubricId ?? null;
  const load = (rubricId: string | null) => loadScorecardCriteria({ workspaceId, jobId, rubricId, seesPrivate });
  const criteria = (pinned ? await load(pinned) : null) ?? (await load(null));
  const shown = new Set(criteria?.items.map((item) => item.key));

  const typeId = invitation?.templateId ?? row.stageTypeId ?? row.jobTypeId;
  const items = kit
    ? itemsForType(kit.items, typeId).filter((item) => shown.has(item.criterionKey))
    : (criteria?.items ?? []).map((item) => ({ criterionKey: item.key, questions: [], minutes: null }));

  // Text written by a person can repeat a private criterion it is not filed under.
  const repeats = seesPrivate ? () => false : await privateTextMatcher(workspaceId, [jobId]);
  const safe = (text: string) => !repeats(text);

  const hidden = await hiddenScoreApplicationIds({ workspaceId, userId, permissions }, [applicationId]);
  const detail = hidden.has(applicationId)
    ? undefined
    : (await loadEvaluationDetails(workspaceId, [applicationId], { permissions })).get(applicationId);
  const gaps = new Set(
    detail?.criteria.filter((c) => c.status === "insufficient_evidence").map((c) => c.key),
  );

  return {
    interview: {
      id: interview.id,
      title: interview.title,
      type: interview.type,
      mode: interview.mode,
      status: interview.status,
      scheduledAt: interview.scheduledAt.toISOString(),
      durationMins: interview.durationMins,
    },
    workspaceId,
    applicationId,
    candidate: { id: interview.candidateId, name: `${row.firstName} ${row.lastName}`.trim() },
    job: { id: jobId, title: row.jobTitle },
    stageId,
    mayGiveFeedback,
    myFeedback: own ? { rating: own.rating, comment: own.comment } : null,
    intro: kit && safe(kit.intro) ? kit.intro : "",
    hasKit: Boolean(kit),
    items: items.map((item) => ({
      key: item.criterionKey,
      questions: item.questions.filter(safe),
      minutes: item.minutes,
      gap: gaps.has(item.criterionKey),
    })),
    criteria,
    resume: file ? { url: file.fileUrl, name: file.fileName, type: file.fileType } : null,
  };
}
