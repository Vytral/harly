import "server-only";

import { createHash } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, max, ne, or, sql } from "drizzle-orm";

import {
  activityEvents,
  aiEvaluations,
  aiEvaluationRevisions,
  applications,
  candidates,
  db,
  evaluationCriteria,
  evaluationCriterionResults,
  evaluationJobs,
  evaluationRubrics,
} from "@harly/db";
import { refreshReviewedScore } from "@/features/evaluations/score-facts";
import { storable } from "@/lib/resume/storable";
import { coverageOfCriteria } from "@/lib/evaluation/score-facts";
import type { CandidateScore } from "@/lib/ai/schemas";
import type { VerdictResult, EvaluationCriterion } from "@/lib/evaluation/verdicts";
import type {
  EvaluationMetadata,
  RuleCriterionResult,
  RulesRubric,
} from "@/lib/evaluation/rules";
import type { StructuredCriterionResult } from "@/lib/evaluation/types";
import type { CandidateFactDocument, TextProvenance } from "@/lib/evaluation/ats-parser";
import { fingerprintSnapshot, stableJson } from "@/lib/evaluation/snapshot";
import type { InputWarning } from "@/lib/evaluation/content-checks";

/** Who runs a queue job. `workerId` must be unique to one run of one worker. */
export type EvaluationJobLease = { jobId: string; workerId: string };

/** The job was reclaimed by another worker, whose result is the one to keep. */
export class EvaluationLeaseLostError extends Error {
  constructor() {
    super("Another worker took over this evaluation.");
    this.name = "EvaluationLeaseLostError";
  }
}

const MAX_ATTEMPTS = 8;
/** A worker that holds a job longer than this is considered dead. */
const LOCK_TTL_MS = 10 * 60_000;

function holdsLease(lease: EvaluationJobLease) {
  return and(
    eq(evaluationJobs.id, lease.jobId),
    eq(evaluationJobs.status, "running"),
    eq(evaluationJobs.lockedBy, lease.workerId),
  );
}

/** Running, but its worker stopped without finishing (restart, crash, deploy). */
function abandonedSince(reclaimBefore: Date) {
  return and(
    eq(evaluationJobs.status, "running"),
    or(isNull(evaluationJobs.lockedAt), lte(evaluationJobs.lockedAt, reclaimBefore)),
  );
}

type PersistEvaluationInput = {
  workspaceId: string;
  candidateId: string;
  applicationId: string;
  jobId: string;
  source: "ai" | "rules";
  provider: string;
  modelId: string;
  engine: string;
  engineVersion: string;
  rubricVersion: string;
  rubricId?: string | null;
  rubricSnapshot?: RulesRubric | null;
  result: CandidateScore | VerdictResult;
  criterionResults?: RuleCriterionResult[];
  /** Verdict rows of a published version; replace the two legacy shapes. */
  verdictRows?: Array<Omit<typeof evaluationCriterionResults.$inferInsert, "evaluationId">>;
  candidateFactsSnapshot?: unknown;
  skillProfilesSnapshot?: unknown;
  /** Full-fidelity trace (§17.3): version metadata + per-criterion details. */
  evaluationMetadataSnapshot?: EvaluationMetadata | null;
  criterionDetailsSnapshot?:
    | StructuredCriterionResult[]
    | RuleCriterionResult[]
    | VerdictResult["criteria"]
    | null;
  /** Phase 5 (§13): display-only quantified achievements, never scored. */
  impactHighlightsSnapshot?: unknown;
  evidenceCoverage?: number | null;
  confidence?: number | null;
  requiresHumanReview?: boolean;
  inputWarnings?: InputWarning[] | null;
  usedResume: boolean;
  generatedById: string | null;
  inputFingerprintSource: unknown;
  database?: typeof db;
  /**
   * The queue job this evaluation runs for. The result is written only while
   * the worker still holds the job, checked in the same transaction; otherwise
   * `EvaluationLeaseLostError` is thrown and nothing is written.
   */
  lease?: EvaluationJobLease;
  /**
   * The timeline entry for this evaluation. It is written in the same
   * transaction as the evaluation, and only when the evaluation changed, so the
   * timeline holds one entry per distinct evaluation and its score is always
   * the persisted one.
   */
  activity?: {
    actorId: string | null;
    jobTitle: string;
    /** How the evaluation was started, e.g. `{ auto: true }`. */
    trigger?: { auto?: true; workflow?: true; aiLimit?: true };
  };
  /** Write nothing over an AI evaluation: these rules only stand in for one. */
  keepAiEvaluation?: boolean;
};

export type PersistedCandidateEvaluation = {
  id: string;
  inputHash: string;
  outputHash: string;
  /**
   * False when the same engine re-ran on the same input and produced the same
   * result: nothing was written, there is no new revision and no new
   * timeline entry.
   */
  changed: boolean;
  /** Nothing was written because an AI evaluation is already stored. */
  keptAi?: true;
};

/** SHA-256 over locale-independent stableJson (shared with snapshot.ts). */
function hash(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function asTextProvenance(value: unknown): TextProvenance | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const candidate = value as Record<string, unknown>;
  if (
    (candidate.sourceType !== "resume" &&
      candidate.sourceType !== "job_description" &&
      candidate.sourceType !== "application_qa" &&
      candidate.sourceType !== "candidate_profile") ||
    typeof candidate.rawText !== "string"
  ) {
    return undefined;
  }
  return {
    sourceType: candidate.sourceType,
    rawText: candidate.rawText,
    ...(typeof candidate.section === "string" ? { section: candidate.section as TextProvenance["section"] } : {}),
    ...(typeof candidate.charStart === "number" ? { charStart: candidate.charStart } : {}),
    ...(typeof candidate.charEnd === "number" ? { charEnd: candidate.charEnd } : {}),
    ...(typeof candidate.lineIndex === "number" ? { lineIndex: candidate.lineIndex } : {}),
    ...(typeof candidate.blockId === "string" ? { blockId: candidate.blockId } : {}),
    ...(typeof candidate.pageNumber === "number" ? { pageNumber: candidate.pageNumber } : {}),
  };
}

function toCriterionRows(
  evaluationId: string,
  results: RuleCriterionResult[] | undefined,
  fallback: CandidateScore["criteria"],
): Array<typeof evaluationCriterionResults.$inferInsert> {
  const normalizedResults =
    results ??
    fallback.map(
      (criterion, index) =>
        ({
          key: `criterion:${index + 1}`,
          label: criterion.label,
          status: criterion.evidence
            ? criterion.score >= 60
              ? "met"
              : "not_met"
            : "unknown",
          score: criterion.evidence ? criterion.score : null,
          weight: 0,
          evidence: criterion.evidence,
          evidenceSource: criterion.evidence ? "evaluation" : null,
          confidence: criterion.evidence ? 50 : 0,
          missingReason: criterion.evidence
            ? null
            : "No evidence returned by the evaluation engine.",
        }) satisfies RuleCriterionResult,
    );
  return normalizedResults.map((criterion) => ({
    evaluationId,
    criterionKey: criterion.key,
    label: criterion.label,
    status: ("extendedStatus" in criterion && criterion.extendedStatus) ? criterion.extendedStatus : criterion.status,
    score: criterion.score,
    weight: criterion.weight,
    evidence: criterion.evidence,
    evidenceSource: criterion.evidenceSource,
    confidence: criterion.confidence,
    missingReason: criterion.missingReason,
  }));
}

async function ensureRubric(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  input: PersistEvaluationInput,
): Promise<string | null> {
  if (!input.rubricSnapshot) return null;
  const configHash = hash(input.rubricSnapshot);
  const [existing] = await tx
    .select({ id: evaluationRubrics.id })
    .from(evaluationRubrics)
    .where(
      and(
        eq(evaluationRubrics.workspaceId, input.workspaceId),
        eq(evaluationRubrics.jobId, input.jobId),
        eq(evaluationRubrics.configHash, configHash),
      ),
    )
    .limit(1);
  if (existing) return existing.id;

  const [latest] = await tx
    .select({ version: max(evaluationRubrics.version) })
    .from(evaluationRubrics)
    .where(
      and(
        eq(evaluationRubrics.workspaceId, input.workspaceId),
        eq(evaluationRubrics.jobId, input.jobId),
      ),
    );
  const [rubric] = await tx
    .insert(evaluationRubrics)
    .values({
      workspaceId: input.workspaceId,
      jobId: input.jobId,
      version: Number(latest?.version ?? 0) + 1,
      status: "system_default",
      configHash,
      createdById: input.generatedById,
      publishedAt: null,
    })
    .onConflictDoNothing()
    .returning({ id: evaluationRubrics.id });
  if (!rubric) {
    const [raced] = await tx
      .select({ id: evaluationRubrics.id })
      .from(evaluationRubrics)
      .where(
        and(
          eq(evaluationRubrics.workspaceId, input.workspaceId),
          eq(evaluationRubrics.jobId, input.jobId),
          eq(evaluationRubrics.configHash, configHash),
        ),
      )
      .limit(1);
    return raced?.id ?? null;
  }

  if (input.rubricSnapshot.criteria.length > 0) {
  await tx.insert(evaluationCriteria).values(
    input.rubricSnapshot.criteria.map((criterion) => ({
      rubricId: rubric.id,
      key: criterion.key,
      label: criterion.label,
      type: criterion.type,
      importance: criterion.importance,
      weight: criterion.weight,
      aliases: criterion.aliases,
      minimumValue: criterion.minimumValue ?? null,
      // Phase 2 governance (§2.3, §3.4): gate semantics must survive the
      // normalized rubric read path, not just the JSON snapshot.
      isKnockout: criterion.isKnockout ?? false,
      excluded: criterion.excluded ?? false,
      sourceProvenance: criterion.sourceProvenance ?? null,
    })),
  );
  }
  return rubric.id;
}

/** Persist the complete, reproducible evaluation atomically with its evidence. */
export async function persistCandidateEvaluation(
  given: PersistEvaluationInput,
) {
  // A model can answer with a NUL or half a surrogate pair, which Postgres refuses.
  const { database: executor, ...data } = given;
  const input: PersistEvaluationInput = { ...storable(data), database: executor };
  const inputHash = hash(input.inputFingerprintSource);
  const outputHash = hash(input.result);
  const values = {
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
    applicationId: input.applicationId,
    jobId: input.jobId,
    rubricId: input.rubricId ?? null,
    source: input.source,
    engine: input.engine,
    engineVersion: input.engineVersion,
    rubricVersion: input.rubricVersion,
    inputHash,
    outputHash,
    evidenceCoverage: input.evidenceCoverage ?? null,
    confidence: input.confidence ?? null,
    requiresHumanReview: input.requiresHumanReview ?? true,
    inputWarnings: input.inputWarnings ?? null,
    evaluationStatus: "completed",
    rubricSnapshot: input.rubricSnapshot ?? null,
    candidateFactsSnapshot: input.candidateFactsSnapshot ?? null,
    skillProfilesSnapshot: input.skillProfilesSnapshot ?? null,
    evaluationMetadataSnapshot: input.evaluationMetadataSnapshot ?? null,
    criterionDetailsSnapshot: input.criterionDetailsSnapshot ?? null,
    impactHighlightsSnapshot: input.impactHighlightsSnapshot ?? null,
    provider: input.provider,
    modelId: input.modelId,
    score: input.result.score,
    recommendation: input.result.recommendation,
    summary: input.result.summary,
    strengths: input.result.strengths,
    gaps: input.result.gaps,
    criteria: input.result.criteria,
    usedResume: input.usedResume,
    generatedById: input.generatedById,
  } satisfies typeof aiEvaluations.$inferInsert;

  const database = input.database ?? db;
  return database.transaction(async (tx): Promise<PersistedCandidateEvaluation> => {
    // Serialize evaluations of one application: repeated "Regenerate" clicks,
    // an MCP call and an automation can land together, and each must see the
    // evaluation the previous one wrote.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`candidate-evaluation:${input.workspaceId}:${input.applicationId}`}, 0))`,
    );
    // Candidate first, as retention and merging lock them: neither may finish
    // between the read of their material and this write. A merge moves the
    // application, and an evaluation left on the duplicate would escape erasure.
    const lockPerson = async (candidateId: string) => {
      const [candidate] = await tx
        .select({ anonymizedAt: candidates.anonymizedAt })
        .from(candidates)
        .where(and(eq(candidates.workspaceId, input.workspaceId), eq(candidates.id, candidateId)))
        .for("share");
      return Boolean(candidate && !candidate.anonymizedAt);
    };
    let available = await lockPerson(input.candidateId);
    const [owner] = await tx
      .select({ candidateId: applications.candidateId })
      .from(applications)
      .where(and(eq(applications.workspaceId, input.workspaceId), eq(applications.id, input.applicationId)));
    if (owner && owner.candidateId !== input.candidateId) {
      values.candidateId = owner.candidateId;
      available = await lockPerson(owner.candidateId);
    }
    if (!owner || !available) {
      throw input.lease ? new EvaluationLeaseLostError() : new Error("The candidate can no longer be evaluated.");
    }
    if (input.lease) {
      // Locks the row, so the job cannot be reclaimed before this commits.
      const [held] = await tx
        .select({ id: evaluationJobs.id })
        .from(evaluationJobs)
        .where(holdsLease(input.lease))
        .for("update");
      if (!held) throw new EvaluationLeaseLostError();
    }
    const rubricId = input.rubricId ?? (await ensureRubric(tx, input));
    values.rubricId = rubricId;

    // Preserve the exact previous evaluation before replacing the compatibility
    // current row. This makes regeneration and resume replacement historical
    // events instead of destructive rewrites (§5.3, §17.3).
    const [previous] = await tx
      .select()
      .from(aiEvaluations)
      .where(
        and(
          eq(aiEvaluations.workspaceId, input.workspaceId),
          eq(aiEvaluations.applicationId, input.applicationId),
        ),
      )
      .limit(1);
    if (previous && input.keepAiEvaluation && previous.source === "ai") {
      return { id: previous.id, inputHash, outputHash, changed: false, keptAi: true };
    }
    if (previous && isSameEvaluation(previous, values)) {
      return { id: previous.id, inputHash, outputHash, changed: false };
    }
    if (previous) {
      const [latestRevision] = await tx
        .select({ revision: max(aiEvaluationRevisions.revision) })
        .from(aiEvaluationRevisions)
        .where(eq(aiEvaluationRevisions.evaluationId, previous.id));
      await tx
        .insert(aiEvaluationRevisions)
        .values({
          evaluationId: previous.id,
          workspaceId: previous.workspaceId,
          applicationId: previous.applicationId,
          revision: Number(latestRevision?.revision ?? 0) + 1,
          snapshot: JSON.parse(JSON.stringify(previous)) as Record<string, unknown>,
        })
        .onConflictDoNothing();
    }

    const [evaluation] = await tx
      .insert(aiEvaluations)
      .values(values)
      .onConflictDoUpdate({
        target: [aiEvaluations.workspaceId, aiEvaluations.applicationId],
        set: { ...values, updatedAt: new Date() },
      })
      .returning({ id: aiEvaluations.id });

    if (!evaluation) throw new Error("Could not persist candidate evaluation.");

    if (input.evaluationMetadataSnapshot && !input.evaluationMetadataSnapshot.evaluationId) {
      await tx
        .update(aiEvaluations)
        .set({
          evaluationMetadataSnapshot: {
            ...input.evaluationMetadataSnapshot,
            evaluationId: evaluation.id,
          },
        })
        .where(eq(aiEvaluations.id, evaluation.id));
    }

    await tx
      .delete(evaluationCriterionResults)
      .where(eq(evaluationCriterionResults.evaluationId, evaluation.id));

    const criterionRows = input.verdictRows
      ? input.verdictRows.map((row) => ({ ...row, evaluationId: evaluation.id }))
      : toCriterionRows(
          evaluation.id,
          input.criterionResults,
          // Only the legacy shape reaches this: verdict results bring their rows.
          input.result.criteria as CandidateScore["criteria"],
        );
    if (criterionRows.length > 0) {
      await tx.insert(evaluationCriterionResults).values(criterionRows);
    }
    // A person's verdicts outlive this run: project them over the new ones.
    await refreshReviewedScore(tx, evaluation.id);

    if (input.activity) {
      await tx.insert(activityEvents).values({
        workspaceId: input.workspaceId,
        actorId: input.activity.actorId,
        entityType: "application",
        entityId: input.applicationId,
        type: input.source === "ai" ? "evaluation.ai_generated" : "evaluation.rules_generated",
        metadata: {
          score: values.score,
          ...coverageOfCriteria(values.source, values.evidenceCoverage, values.criteria),
          recommendation: values.recommendation,
          jobTitle: input.activity.jobTitle,
          source: input.source,
          ...input.activity.trigger,
          inputHash,
        },
      });
    }

    return { id: evaluation.id, inputHash, outputHash, changed: true };
  });
}

/**
 * The same engine, rubric and input produced the same result as the stored
 * evaluation. Re-running the deterministic rules (or an AI that answered
 * identically) is not a new evaluation.
 */
function isSameEvaluation(
  previous: typeof aiEvaluations.$inferSelect,
  next: Pick<
    typeof aiEvaluations.$inferInsert,
    | "source" | "engine" | "engineVersion" | "rubricVersion" | "inputHash" | "outputHash"
    | "evaluationStatus" | "inputWarnings"
  >,
): boolean {
  return (
    previous.evaluationStatus === "completed" &&
    previous.source === next.source &&
    previous.engine === next.engine &&
    previous.engineVersion === next.engineVersion &&
    previous.rubricVersion === next.rubricVersion &&
    previous.inputHash === next.inputHash &&
    previous.outputHash === next.outputHash &&
    stableJson(previous.inputWarnings ?? null) === stableJson(next.inputWarnings ?? null)
  );
}

export function hashEvaluationInput(value: unknown): string {
  return hash(value);
}

/**
 * Phase 2 exit gate (§24): reuse persisted parse snapshots when the resume
 * has not changed, so rubric/job changes re-run match/score only.
 *
 * Returns validated candidate facts, or null when no reusable snapshot
 * exists (first evaluation, new resume, unreadable snapshot). Skill profiles
 * are always rebuilt by callers: they embed current answers/profile skills,
 * which may change while the resume stays identical.
 */
export async function findReusableCandidateFacts(input: {
  workspaceId: string;
  applicationId: string;
  resumeText: string | null;
}): Promise<CandidateFactDocument | null> {
  if (!input.resumeText) return null;
  const [row] = await db
    .select({ snapshot: aiEvaluations.candidateFactsSnapshot })
    .from(aiEvaluations)
    .where(
      and(
        eq(aiEvaluations.workspaceId, input.workspaceId),
        eq(aiEvaluations.applicationId, input.applicationId),
      ),
    )
    .limit(1);
  const snapshot = row?.snapshot as CandidateFactDocument | null;
  if (!snapshot || snapshot.schemaVersion !== 2 || typeof snapshot.rawText !== "string") {
    return null;
  }
  if (fingerprintSnapshot(snapshot.rawText) !== fingerprintSnapshot(input.resumeText)) {
    return null;
  }
  return snapshot;
}

export type PublishedRubric = {
  id: string;
  version: number;
  criteria: EvaluationCriterion[];
};

/**
 * The criteria a job is evaluated against: its published version, or with
 * `rubricId` that version of the same job (to preview a draft). Null when the
 * job has none, or an empty one.
 */
export async function getPublishedRubric(
  workspaceId: string,
  jobId: string,
  options: { rubricId?: string; database?: typeof db } = {},
): Promise<PublishedRubric | null> {
  const database = options.database ?? db;
  const [rubric] = await database
    .select({ id: evaluationRubrics.id, version: evaluationRubrics.version })
    .from(evaluationRubrics)
    .where(
      and(
        eq(evaluationRubrics.workspaceId, workspaceId),
        eq(evaluationRubrics.jobId, jobId),
        options.rubricId
          ? eq(evaluationRubrics.id, options.rubricId)
          : eq(evaluationRubrics.status, "published"),
      ),
    )
    .orderBy(desc(evaluationRubrics.version))
    .limit(1);
  if (!rubric) return null;
  const criteria = await database
    .select()
    .from(evaluationCriteria)
    .where(eq(evaluationCriteria.rubricId, rubric.id))
    .orderBy(asc(evaluationCriteria.position), asc(evaluationCriteria.key));
  if (criteria.length === 0) return null;
  return {
    id: rubric.id,
    version: rubric.version,
    criteria: criteria.map((criterion) => ({
      key: criterion.key,
      label: criterion.label,
      type: criterion.type as EvaluationCriterion["type"],
      importance: criterion.importance as EvaluationCriterion["importance"],
      weight: criterion.weight,
      aliases: Array.isArray(criterion.aliases)
        ? (criterion.aliases as string[])
        : [],
      minimumValue: criterion.minimumValue ?? undefined,
      // Gate semantics must survive the published-rubric round trip (§2.3, §3.4).
      isKnockout: criterion.isKnockout,
      excluded: criterion.excluded,
      sourceProvenance: asTextProvenance(criterion.sourceProvenance),
      description: criterion.description,
      assessedIn: criterion.assessedIn ?? "both",
    })),
  };
}

export async function enqueueCandidateEvaluationJob(input: {
  workspaceId: string;
  applicationId: string;
  candidateId: string;
  jobId: string;
}) {
  const [job] = await db
    .insert(evaluationJobs)
    .values({
      ...input,
      dedupeKey: `application:${input.applicationId}`,
      status: "pending",
    })
    .onConflictDoNothing({
      target: [evaluationJobs.workspaceId, evaluationJobs.dedupeKey],
    })
    .returning({ id: evaluationJobs.id });

  if (job) return job;
  const [existing] = await db
    .select({ id: evaluationJobs.id })
    .from(evaluationJobs)
    .where(
      and(
        eq(evaluationJobs.workspaceId, input.workspaceId),
        eq(evaluationJobs.dedupeKey, `application:${input.applicationId}`),
      ),
    )
    .limit(1);
  if (!existing) throw new Error("Could not enqueue candidate evaluation.");
  return existing;
}

/**
 * Take a job for an evaluation that runs inline, right after the application is
 * created. False when a live worker already has it (the cron got there first).
 */
export async function claimEvaluationJob(lease: EvaluationJobLease): Promise<boolean> {
  const now = new Date();
  const [claimed] = await db
    .update(evaluationJobs)
    .set({
      status: "running",
      attempts: sql`${evaluationJobs.attempts} + 1`,
      startedAt: now,
      lockedAt: now,
      lockedBy: lease.workerId,
      lastError: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(evaluationJobs.id, lease.jobId),
        or(
          ne(evaluationJobs.status, "running"),
          and(
            abandonedSince(new Date(now.getTime() - LOCK_TTL_MS)),
            lt(evaluationJobs.attempts, MAX_ATTEMPTS),
          ),
        ),
      ),
    )
    .returning({ id: evaluationJobs.id });
  return Boolean(claimed);
}

/** No effect when the worker no longer holds the job. */
export async function markEvaluationJobCompleted(lease: EvaluationJobLease) {
  await db
    .update(evaluationJobs)
    .set({
      status: "completed",
      nextRetryAt: null,
      completedAt: new Date(),
      lockedAt: null,
      lockedBy: null,
      updatedAt: new Date(),
    })
    .where(holdsLease(lease));
}

/** No effect when the worker no longer holds the job. */
export async function markEvaluationJobFailed(lease: EvaluationJobLease, error: string) {
  const [job] = await db
    .select({ attempts: evaluationJobs.attempts })
    .from(evaluationJobs)
    .where(holdsLease(lease))
    .limit(1);
  if (!job) return;
  const deadLetter = job.attempts >= MAX_ATTEMPTS;
  const retryAt = new Date(
    Date.now() + Math.min(60 * 60_000, 60_000 * 2 ** Math.min(job.attempts, 6)),
  );
  await db
    .update(evaluationJobs)
    .set({
      status: deadLetter ? "dead_letter" : "failed",
      nextRetryAt: deadLetter ? null : retryAt,
      lastError: error.slice(0, 1000),
      lockedAt: null,
      lockedBy: null,
      updatedAt: new Date(),
    })
    .where(holdsLease(lease));
}

export async function claimDueEvaluationJobs(input: {
  workerId: string;
  limit?: number;
  lockTtlMs?: number;
}) {
  const now = new Date();
  const reclaimBefore = new Date(
    now.getTime() - (input.lockTtlMs ?? LOCK_TTL_MS),
  );
  return db.transaction(async (tx) => {
    // A job that keeps killing its worker must stop being retried.
    await tx
      .update(evaluationJobs)
      .set({
        status: "dead_letter",
        nextRetryAt: null,
        lockedAt: null,
        lockedBy: null,
        lastError: `Maximum attempts (${MAX_ATTEMPTS}) reached while recovering an interrupted evaluation.`,
        updatedAt: now,
      })
      .where(
        and(
          isNull(evaluationJobs.runId),
          abandonedSince(reclaimBefore),
          gte(evaluationJobs.attempts, MAX_ATTEMPTS),
        ),
      );

    const rows = await tx
      .select()
      .from(evaluationJobs)
      .where(
        and(
          // Jobs of a re-evaluation run are claimed by the run worker.
          isNull(evaluationJobs.runId),
          or(
          and(
            inArray(evaluationJobs.status, ["pending", "failed"]),
            or(
              isNull(evaluationJobs.nextRetryAt),
              lte(evaluationJobs.nextRetryAt, now),
            ),
            or(
              isNull(evaluationJobs.lockedAt),
              lte(evaluationJobs.lockedAt, reclaimBefore),
            ),
          ),
          and(abandonedSince(reclaimBefore), lt(evaluationJobs.attempts, MAX_ATTEMPTS)),
          ),
        ),
      )
      .limit(input.limit ?? 25)
      .for("update", { skipLocked: true });
    if (rows.length === 0) return rows;
    await tx
      .update(evaluationJobs)
      .set({
        status: "running",
        attempts: sql`${evaluationJobs.attempts} + 1`,
        lockedAt: now,
        lockedBy: input.workerId,
        startedAt: now,
        updatedAt: now,
      })
      .where(
        inArray(
          evaluationJobs.id,
          rows.map((row) => row.id),
        ),
      );
    return rows;
  });
}
