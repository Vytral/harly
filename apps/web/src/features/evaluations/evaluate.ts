import { createLogger } from "@/lib/logger";
import "server-only";

import { and, eq } from "drizzle-orm";

import {
  applicationAnswers,
  applicationQuestions,
  applications,
  candidates,
  db,
  jobs,
} from "@harly/db";

import {
  aiEngineVersion,
  sourceScopedEvaluationFields,
  VERDICT_PROMPT_VERSION,
} from "@/features/evaluations/source-fields";
import {
  findReusableCandidateFacts,
  getPublishedRubric,
  persistCandidateEvaluation,
  type EvaluationJobLease,
  type PublishedRubric,
} from "@/features/evaluations/service";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { logAiCandidateDecision } from "@/lib/ai/governance";
import { AiLimitError, isAiLimitError } from "@/lib/ai/limit-error";
import {
  judgeCandidateWithAI,
  scoreCandidateWithAI,
  type ScoreCandidateInput,
} from "@/lib/ai/surfaces/score-candidate";
import { checkContent, type InputWarning } from "@/lib/evaluation/content-checks";
import type { EvaluationMode } from "@/lib/evaluation/mode";
import { coverageOfCriteria, type CoverageBasis } from "@/lib/evaluation/score-facts";
import type { Recommendation, Verdict } from "@/lib/evaluation/projection";
import {
  evaluateCandidateWithRulesAsync,
  RULES_EVALUATION_VERSION,
} from "@/lib/evaluation/rules";
import { checkRulesVerdicts } from "@/lib/evaluation/support";
import {
  interviewOnlyVerdict,
  projectVerdicts,
  rulesVerdicts,
  type VerdictNarrative,
} from "@/lib/evaluation/verdicts";
import { loadResumeDocument } from "@/lib/resume/load-resume-text";

const log = createLogger("evaluations");

/**
 * - `manual`, `auto` and `workflow` differ only in the timeline entry and in
 *   that a workflow also emits `evaluation.completed`;
 * - `run` (re-evaluation of many applications) emits nothing per application;
 * - `preview` never writes an evaluation, a timeline entry or an event.
 */
export type EvaluationTrigger = "manual" | "auto" | "workflow" | "run" | "preview";

export type EvaluateApplicationInput = {
  workspaceId: string;
  applicationId: string;
  /** Who asked; null when nobody did. Permission is checked by the caller. */
  actor: { id: string; email?: string } | null;
  trigger: EvaluationTrigger;
  /** `rules` skips the provider even when one is configured. */
  engine?: "rules" | "ai";
  /**
   * A version of this job other than the published one, for a preview; or the
   * version a run was started for, where null means the implicit criteria.
   */
  rubricId?: string | null;
  /** Told the tokens of each AI call, and when they are stored. */
  onUsage?: (tokens: number, stored: Promise<void>) => void;
  lease?: EvaluationJobLease;
  /** Preview only: made-up material for this job, instead of an application. */
  sample?: { jobId: string; resumeText: string };
  /** Workflow run that asked, so its own event cannot loop it. */
  parentRunId?: string;
  database?: typeof db;
};

export type EvaluationOutcome = {
  applicationId: string;
  candidateId: string;
  jobId: string;
  /** Null for a preview. */
  evaluationId: string | null;
  /** False when nothing was written. */
  changed: boolean;
  source: "ai" | "rules";
  /** A provider is configured but this result came from the rules. */
  aiFellBack: boolean;
  /** ... because the workspace's monthly AI token limit was reached. */
  aiLimitReached: boolean;
  score: number | null;
  /** Share (0-100) of the criteria weight that has a verdict; null without a version. */
  coverage: number | null;
  recommendation: Recommendation;
  requiresHumanReview: boolean;
  /** Stated next to the score wherever it travels. */
  evidenceCoverage: number | null;
  evidenceCoverageBasis: CoverageBasis | null;
  /** Published version used; null when the job has none. */
  rubric: { id: string; version: number } | null;
  /** Per criterion, only with a version. */
  verdicts: Verdict[] | null;
  summary: string;
  /** Text in the candidate's material that a person should look at. */
  inputWarnings: InputWarning[];
};

/**
 * What an evaluation reads: the application (or made-up material for a job) as
 * it is handed to both engines. Permission is checked by the caller.
 */
export async function loadEvaluationMaterial(
  input: Pick<EvaluateApplicationInput, "workspaceId" | "applicationId" | "sample" | "database">,
) {
  const { workspaceId, applicationId } = input;
  const database = input.database ?? db;
  const [row] = input.sample
    ? await sampleRow(database, workspaceId, input.sample.jobId)
    : await database
        .select({
          applicationId: applications.id,
          candidateId: candidates.id,
          jobId: jobs.id,
          firstName: candidates.firstName,
          lastName: candidates.lastName,
          headline: candidates.headline,
          location: candidates.location,
          skills: candidates.skills,
          experienceYears: candidates.experienceYears,
          jobTitle: jobs.title,
          jobDescription: jobs.description,
          jobRequirements: jobs.requirements,
          jobSector: jobs.sector,
          jobExperienceLevel: jobs.experienceLevel,
          jobEducation: jobs.education,
          jobKeywords: jobs.keywords,
          evaluationMode: jobs.evaluationMode,
          appliedAt: applications.appliedAt,
          applicationCreatedAt: applications.createdAt,
        })
        .from(applications)
        .innerJoin(
          candidates,
          and(eq(candidates.workspaceId, workspaceId), eq(candidates.id, applications.candidateId)),
        )
        .innerJoin(jobs, and(eq(jobs.workspaceId, workspaceId), eq(jobs.id, applications.jobId)))
        .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, applicationId)))
        .limit(1);
  if (!row) return null;

  const [resume, answerRows] = input.sample
    ? [{ text: input.sample.resumeText, document: null }, []]
    : await Promise.all([
      // Unreadable sources resolve to text: null, a profile-only evaluation.
      loadResumeDocument({ workspaceId, candidateId: row.candidateId }),
      database
        .select({
          question: applicationQuestions.label,
          askedAs: applicationAnswers.questionLabel,
          answer: applicationAnswers.answer,
        })
        .from(applicationAnswers)
        .innerJoin(
          applicationQuestions,
          and(
            eq(applicationQuestions.workspaceId, workspaceId),
            eq(applicationQuestions.id, applicationAnswers.questionId),
          ),
        )
        .where(
          and(
            eq(applicationAnswers.workspaceId, workspaceId),
            eq(applicationAnswers.applicationId, applicationId),
          ),
        )
        .orderBy(applicationQuestions.order),
      ]);

  const evaluationMode: EvaluationMode =
    row.evaluationMode === "relaxed" || row.evaluationMode === "strict"
      ? row.evaluationMode
      : "balanced";
  const referenceDate = row.appliedAt ?? row.applicationCreatedAt;
  const skills = Array.isArray(row.skills) ? (row.skills as string[]) : [];
  // Also the input fingerprint: changing its shape re-records every evaluation.
  const scoreInput = {
    job: {
      title: row.jobTitle,
      description: row.jobDescription,
      requirements: row.jobRequirements,
      sector: row.jobSector,
      experienceLevel: row.jobExperienceLevel,
      education: row.jobEducation,
      keywords: Array.isArray(row.jobKeywords) ? (row.jobKeywords as string[]) : [],
      evaluationMode,
    },
    candidate: {
      fullName: `${row.firstName} ${row.lastName}`,
      headline: row.headline,
      location: row.location,
      resumeText: resume.text,
      // What the candidate was asked then, not the question's current wording.
      answers: answerRows.map((answer) => ({
        question: answer.askedAs ?? answer.question,
        answer: answer.answer,
      })),
      skills,
      experienceYears: row.experienceYears,
    },
    // Pin current-role math to an immutable application event. A missing
    // appliedAt must not silently fall through to wall-clock time.
    referenceDate:
      referenceDate && !Number.isNaN(new Date(referenceDate).getTime())
        ? new Date(referenceDate).toISOString()
        : "1970-01-01T00:00:00.000Z",
    sourceDocument: resume.document ?? undefined,
  } satisfies ScoreCandidateInput & { referenceDate: string; sourceDocument: unknown };

  return { row, resume, answerCount: answerRows.length, evaluationMode, skills, scoreInput };
}

async function sampleRow(database: typeof db, workspaceId: string, jobId: string) {
  const rows = await database
    .select({
      jobId: jobs.id,
      jobTitle: jobs.title,
      jobDescription: jobs.description,
      jobRequirements: jobs.requirements,
      jobSector: jobs.sector,
      jobExperienceLevel: jobs.experienceLevel,
      jobEducation: jobs.education,
      jobKeywords: jobs.keywords,
      evaluationMode: jobs.evaluationMode,
    })
    .from(jobs)
    .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.id, jobId)))
    .limit(1);
  return rows.map((row) => ({
    ...row,
    applicationId: "sample",
    candidateId: "sample",
    firstName: "Sample",
    lastName: "Applicant",
    headline: null,
    location: null,
    skills: [],
    experienceYears: null,
    appliedAt: new Date(),
    applicationCreatedAt: new Date(),
  }));
}

/**
 * The one evaluation pipeline. The rules engine always runs; a configured
 * provider replaces its judgement and any provider failure falls back to it.
 * Returns null when the application is not in the workspace.
 *
 * At the monthly token limit: a run or an automation step gets `AiLimitError`
 * (they wait or fail), a stored AI evaluation is never replaced by the rules
 * (also `AiLimitError`), and everything else is scored by the rules and marked.
 */
export async function evaluateApplication(
  input: EvaluateApplicationInput,
): Promise<EvaluationOutcome | null> {
  const { workspaceId, applicationId, trigger } = input;
  const database = input.database ?? db;
  const persist = trigger !== "preview";
  if (input.rubricId !== undefined && persist && trigger !== "run") {
    throw new Error("Only a preview or a run can evaluate a chosen version.");
  }

  if (input.sample && persist) throw new Error("Only a preview can evaluate made-up material.");
  const aiConfig = input.engine === "rules" ? null : await getWorkspaceAiConfig(workspaceId);
  const material = await loadEvaluationMaterial(input);
  if (!material) return null;
  const { row, resume, answerCount, evaluationMode, skills, scoreInput } = material;

  const rubric =
    input.rubricId === null
      ? null
      : await getPublishedRubric(workspaceId, row.jobId, { rubricId: input.rubricId, database });
  if (input.rubricId && !rubric) throw new Error("That criteria version does not belong to this job.");
  const reusableFacts = input.sample
    ? null
    : await findReusableCandidateFacts({ workspaceId, applicationId, resumeText: resume.text });
  const rules = await evaluateCandidateWithRulesAsync({
    ...scoreInput,
    rubric: rubric
      ? { version: `job-rubric-v${rubric.version}`, criteria: rubric.criteria }
      : undefined,
    candidateFacts: reusableFacts ?? undefined,
  });

  const usage = {
    workspaceId,
    jobId: row.jobId,
    grant: { admitted: false },
    // Previews are accounted apart from the evaluations that run on their own.
    surface: persist ? "score" : "score_preview",
    onRecorded: input.onUsage,
  };
  const judge = async (config: AiConfig) => {
    const judged = rubric
      ? await judgeAgainstVersion({ rubric, aiConfig: config, scoreInput, rules, usage, mode: evaluationMode })
      : null;
    return { judged, legacy: judged ? null : await scoreWithoutVersion({ aiConfig: config, scoreInput, rules, usage }) };
  };
  let limited = false;
  const { judged, legacy } = await judge(aiConfig).catch((error) => {
    if (!isAiLimitError(error) || trigger === "run" || trigger === "workflow") throw error;
    limited = true;
    return judge(null);
  });
  // Warnings ask for a person; they never touch the score.
  const inputWarnings = checkContent([
    { source: "resume", text: resume.text },
    ...scoreInput.candidate.answers.map((a) => ({ source: "application_answer" as const, text: a.answer })),
    { source: "profile", text: [row.headline ?? "", skills.join(", ")].join("\n") },
  ]);
  const source = judged?.source ?? legacy!.source;
  const result = judged?.result ?? legacy!.result;
  const ai = source === "ai" ? aiConfig : null;
  // A person looks at what the rules scored in the model's place.
  const requiresHumanReview =
    limited ||
    inputWarnings.length > 0 ||
    (judged
      ? judged.projection.requiresHumanReview
      : sourceScopedEvaluationFields(source, rules, legacy!.result).requiresHumanReview);

  const outcome: EvaluationOutcome = {
    applicationId,
    candidateId: row.candidateId,
    jobId: row.jobId,
    evaluationId: null,
    changed: false,
    source,
    aiFellBack: Boolean(aiConfig) && source === "rules",
    aiLimitReached: limited,
    score: result.score,
    coverage: judged?.projection.coverage ?? null,
    recommendation: result.recommendation,
    requiresHumanReview,
    ...coverageOfCriteria(
      source,
      judged
        ? judged.projection.coverage
        : sourceScopedEvaluationFields(source, rules, legacy!.result).evidenceCoverage,
      result.criteria,
    ),
    rubric: rubric ? { id: rubric.id, version: rubric.version } : null,
    verdicts: judged?.verdicts ?? null,
    summary: result.summary,
    inputWarnings,
  };
  if (!persist) return outcome;

  const persisted = await persistCandidateEvaluation({
    workspaceId,
    candidateId: row.candidateId,
    applicationId,
    jobId: row.jobId,
    rubricId: rubric?.id,
    source,
    provider: ai ? ai.provider : "harly",
    modelId: ai ? ai.modelId : RULES_EVALUATION_VERSION,
    engine: ai ? "provider-ai" : "harly-rules",
    engineVersion: ai
      ? aiEngineVersion(ai.modelId, evaluationMode, rubric ? VERDICT_PROMPT_VERSION : undefined)
      : `${RULES_EVALUATION_VERSION}:${evaluationMode}`,
    rubricVersion: rules.rubric.version,
    rubricSnapshot: rules.rubric,
    result,
    ...(judged
      ? {
          verdictRows: judged.rows,
          criterionDetailsSnapshot: judged.result.criteria,
          evidenceCoverage: judged.projection.coverage,
          confidence: ai ? null : rules.confidence,
          requiresHumanReview,
        }
      : { ...sourceScopedEvaluationFields(source, rules, legacy!.result), requiresHumanReview }),
    inputWarnings: inputWarnings.length > 0 ? inputWarnings : null,
    candidateFactsSnapshot: rules.candidateFacts,
    skillProfilesSnapshot: rules.skillProfiles,
    evaluationMetadataSnapshot: {
      ...rules.metadata,
      ...(rubric ? { rubricId: rubric.id } : {}),
      ...(rubric && ai ? { modelId: ai.modelId, promptVersion: VERDICT_PROMPT_VERSION } : {}),
      ...(limited ? { aiLimitReached: true } : {}),
      // A model was asked and the fixed rules answered: the monitoring report counts these.
      ...(outcome.aiFellBack ? { aiFellBack: true } : {}),
    },
    impactHighlightsSnapshot: rules.impactHighlights,
    usedResume: resume.text !== null,
    generatedById: input.actor?.id ?? null,
    inputFingerprintSource: rubric
      ? { ...scoreInput, rubric: { id: rubric.id, version: rubric.version } }
      : scoreInput,
    lease: input.lease,
    keepAiEvaluation: limited,
    database,
    activity: {
      actorId: input.actor?.id ?? null,
      jobTitle: row.jobTitle,
      trigger: {
        ...(trigger === "auto" ? { auto: true as const } : {}),
        ...(trigger === "workflow" ? { workflow: true as const } : {}),
        ...(limited ? { aiLimit: true as const } : {}),
      },
    },
  });
  if (persisted.keptAi) throw new AiLimitError();
  outcome.evaluationId = persisted.id;
  outcome.changed = persisted.changed;

  if (trigger === "workflow") {
    // Dynamic import breaks a module cycle: the automations engine calls this,
    // and emitting reaches the engine again. The event lets a workflow branch
    // on this same evaluation.
    const { emitWebhookEvent } = await import("@/server/webhooks/emit");
    await emitWebhookEvent(
      workspaceId,
      "evaluation.completed",
      {
        application: { id: applicationId, jobId: row.jobId },
        candidate: { id: row.candidateId },
        evaluation: {
          id: persisted.id,
          score: result.score,
          evidenceCoverage: outcome.evidenceCoverage,
          evidenceCoverageBasis: outcome.evidenceCoverageBasis,
          recommendation: result.recommendation,
          source,
          ...(outcome.rubric ? { rubric: outcome.rubric, requiresHumanReview } : {}),
        },
      },
      { parentRunId: input.parentRunId, database },
    ).catch((error) => log.error({ err: error, applicationId }, "Failed to emit evaluation.completed"));
  }

  if (ai) {
    await logAiCandidateDecision({
      workspaceId,
      candidateId: row.candidateId,
      applicationId,
      jobId: row.jobId,
      provider: ai.provider,
      modelId: ai.modelId,
      actor: input.actor?.email ? { id: input.actor.id, email: input.actor.email } : undefined,
      inputFingerprintSource: scoreInput,
      outputFingerprintSource: result,
      inputSummary: {
        usedResume: resume.text !== null,
        answerCount,
        skillsCount: skills.length,
      },
      outputSummary: {
        score: result.score,
        recommendation: result.recommendation,
        criteriaCount: result.criteria.length,
      },
    });
  }

  return outcome;
}

type AiConfig = Awaited<ReturnType<typeof getWorkspaceAiConfig>>;
type Rules = Awaited<ReturnType<typeof evaluateCandidateWithRulesAsync>>;
type Usage = {
  workspaceId: string;
  jobId: string;
  surface: string;
  onRecorded?: EvaluateApplicationInput["onUsage"];
};

/** Provider failures are never logged with the answer, which quotes the candidate. */
function logFallback(error: unknown) {
  log.warn({ err: error }, "AI evaluation unavailable; falling back to deterministic rules");
}

/** Jobs without published criteria: criteria derived from the job fields. */
async function scoreWithoutVersion(input: {
  aiConfig: AiConfig;
  scoreInput: ScoreCandidateInput;
  rules: Rules;
  usage: Usage;
}) {
  if (input.aiConfig) {
    try {
      const result = await scoreCandidateWithAI(input.aiConfig, input.scoreInput, input.usage);
      return { source: "ai" as const, result };
    } catch (error) {
      if (isAiLimitError(error)) throw error;
      logFallback(error);
    }
  }
  return { source: "rules" as const, result: input.rules.result };
}

function rulesMaterials(candidate: ScoreCandidateInput["candidate"]) {
  return [
    { source: "resume" as const, text: candidate.resumeText ?? "" },
    ...candidate.answers.map((a) => ({
      source: "application_answer" as const,
      text: a.answer,
      question: a.question,
    })),
    { source: "profile" as const, text: [candidate.headline ?? "", ...(candidate.skills ?? [])].join("\n") },
  ];
}

async function judgeAgainstVersion(input: {
  rubric: PublishedRubric;
  aiConfig: AiConfig;
  scoreInput: ScoreCandidateInput;
  rules: Rules;
  usage: Usage;
  mode: EvaluationMode;
}) {
  const { criteria } = input.rubric;
  let source: "ai" | "rules" = "rules";
  let verdicts: Verdict[] | null = null;
  let narrative: VerdictNarrative | undefined;
  if (input.aiConfig) {
    try {
      const asked = criteria.filter((criterion) => criterion.assessedIn !== "interview");
      const answer = await judgeCandidateWithAI(input.aiConfig, input.scoreInput, asked, input.usage);
      const byKey = new Map(answer.verdicts.map((verdict) => [verdict.key, verdict]));
      verdicts = criteria.map((c) => byKey.get(c.key) ?? interviewOnlyVerdict(c.key));
      narrative = answer.narrativeStale ? undefined : answer;
      source = "ai";
    } catch (error) {
      if (isAiLimitError(error)) throw error;
      logFallback(error);
    }
  }
  verdicts ??= checkRulesVerdicts({
    criteria,
    verdicts: rulesVerdicts(criteria, input.rules, input.scoreInput.candidate.experienceYears),
    materials: rulesMaterials(input.scoreInput.candidate),
    jobText: [input.scoreInput.job.description, input.scoreInput.job.requirements ?? ""].join("\n"),
    referenceDate: input.scoreInput.referenceDate,
  });
  return {
    source,
    verdicts,
    ...projectVerdicts({ criteria, verdicts, mode: input.mode, narrative }),
  };
}
