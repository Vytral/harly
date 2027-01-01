/**
 * The verdict contract shared by the rules engine and the model, and how a set
 * of verdicts is written down.
 */
import type { RulesCriterion, RulesEvaluation } from "./rules";
import {
  projectScore,
  verdictScore,
  type Projection,
  type Recommendation,
  type Verdict,
} from "./projection";
import type { EvaluationMode } from "./mode";
import type { Support } from "./support";
import type { StructuredCriterionResult } from "./types";

export type CriterionAssessedIn = "application" | "interview" | "both";

/** A criterion of a published scoring-criteria version. */
export type EvaluationCriterion = RulesCriterion & {
  /** Private guidance for evaluators and the model. */
  description: string | null;
  assessedIn: CriterionAssessedIn;
};

function absent(key: string, missing: string, status: Verdict["status"] = "insufficient_evidence"): Verdict {
  return { key, status, quote: null, source: null, confidence: null, missing, quoteVerified: null };
}

/** Criteria only an interview can assess are not judged on the application. */
export function interviewOnlyVerdict(key: string): Verdict {
  return absent(key, "Assessed in the interview.", "not_applicable");
}

/**
 * The deterministic engine reports a shortfall when it simply could not measure
 * a duration. That is missing information, never a failed requirement.
 */
function durationUnknown(
  criterion: RulesCriterion,
  result: StructuredCriterionResult,
  rules: RulesEvaluation,
  declaredYears: number | null | undefined,
): boolean {
  if (criterion.type === "experience_years" || criterion.type === "experience_duration") {
    const facts = rules.candidateFacts;
    return (
      !declaredYears &&
      (facts.totalWorkDurationMonths === 0 || facts.workHistory.some((role) => !role.durationMonths))
    );
  }
  if (criterion.type === "education" || !criterion.minimumValue) return false;
  const upperBound = result.evidence?.relevantDurationUpperBoundMonths ?? 0;
  return upperBound === 0 || upperBound >= criterion.minimumValue * 12;
}

export function rulesVerdicts(
  criteria: readonly EvaluationCriterion[],
  rules: RulesEvaluation,
  declaredYears?: number | null,
): Verdict[] {
  const results = new Map(rules.criterionAssessments.map((result) => [result.criterionId, result]));
  return criteria.map((criterion): Verdict => {
    if (criterion.assessedIn === "interview") return interviewOnlyVerdict(criterion.key);
    if (criterion.type === "custom") {
      return absent(criterion.key, "This criterion cannot be checked automatically.");
    }
    const result = results.get(criterion.key);
    if (!result) return absent(criterion.key, "Not checked.");
    const evidence = result.evidence;
    const found = (status: Verdict["status"]): Verdict => ({
      key: criterion.key,
      status,
      quote: evidence?.verbatimSnippet ?? null,
      source: !evidence
        ? null
        : evidence.provenance.sourceType === "resume"
          ? "resume"
          : evidence.provenance.sourceType === "application_qa"
            ? "application_answer"
            : "profile",
      confidence: !evidence
        ? null
        : evidence.confidence >= 85
          ? "high"
          : evidence.confidence >= 60
            ? "medium"
            : "low",
      missing: status === "met" ? null : result.missingReason,
      quoteVerified: null,
    });

    // The matcher reads a disqualifier backwards: `not_met` is a hit, and
    // absence comes out as `met`.
    if (criterion.excluded) {
      return result.status === "not_met" && evidence
        ? { ...found("met"), missing: null }
        : absent(criterion.key, "Nothing shows that this disqualifier applies.");
    }
    if (result.status === "met") return found("met");
    if (
      (result.status === "partially_met" || result.status === "not_met") &&
      evidence &&
      !durationUnknown(criterion, result, rules, declaredYears)
    ) {
      return found(result.status === "not_met" ? "not_met" : "partial");
    }
    return absent(criterion.key, result.missingReason ?? "No evidence found.");
  });
}

export type VerdictResult = {
  score: number | null;
  recommendation: Recommendation;
  summary: string;
  strengths: string[];
  gaps: string[];
  criteria: Array<{
    key: string;
    label: string;
    status: Verdict["status"];
    score: number | null;
    evidence: string | null;
    disqualifier?: true;
    support?: Support;
  }>;
};

export type VerdictNarrative = { summary: string; strengths: string[]; gaps: string[] };

function describe(
  criteria: readonly EvaluationCriterion[],
  verdicts: ReadonlyMap<string, Verdict>,
  projection: Projection,
): VerdictNarrative {
  const strengths: string[] = [];
  const gaps: string[] = [];
  let applicable = 0;
  let answered = 0;
  for (const criterion of criteria) {
    const verdict = verdicts.get(criterion.key)!;
    if (criterion.excluded) {
      if (verdict.status === "met") gaps.push(`${criterion.label}: disqualifier found.`);
      continue;
    }
    if (verdict.status === "not_applicable") continue;
    applicable++;
    if (verdict.status !== "insufficient_evidence") answered++;
    if (verdict.status === "met") {
      strengths.push(verdict.quote ? `${criterion.label}: ${verdict.quote}` : criterion.label);
    } else if (verdict.status === "not_met") {
      gaps.push(`${criterion.label}: ${verdict.missing ?? "Not met."}`);
    } else if (verdict.status === "insufficient_evidence" && criterion.importance === "required") {
      gaps.push(`${criterion.label}: No evidence yet.`);
    }
  }
  const summary = [
    `Found evidence on ${answered} of ${applicable} criteria (${projection.coverage}% coverage).`,
    projection.score === null ? "There is not enough information to score." : null,
    projection.requiresHumanReview ? "A person should review this evaluation." : null,
  ]
    .filter(Boolean)
    .join(" ");
  return { summary, strengths, gaps };
}

/** Score the verdicts and write them down for storage and display. */
export function projectVerdicts(input: {
  criteria: readonly EvaluationCriterion[];
  verdicts: readonly Verdict[];
  mode: EvaluationMode;
  /** The model's prose. The rules engine writes its own. */
  narrative?: VerdictNarrative;
}) {
  const byKey = new Map(input.verdicts.map((verdict) => [verdict.key, verdict]));
  const projected = projectScore(input.criteria, input.verdicts, input.mode);
  // A claim that did not survive its check needs a person, disqualifiers included.
  const withdrawn = input.verdicts.some(
    (verdict) => verdict.support && verdict.status === "insufficient_evidence",
  );
  const projection = {
    ...projected,
    requiresHumanReview: projected.requiresHumanReview || withdrawn,
  };
  const narrative = input.narrative ?? describe(input.criteria, byKey, projection);
  const result: VerdictResult = {
    score: projection.score,
    recommendation: projection.recommendation,
    summary: narrative.summary,
    strengths: narrative.strengths.slice(0, 8),
    gaps: narrative.gaps.slice(0, 8),
    criteria: input.criteria.map((criterion) => {
      const verdict = byKey.get(criterion.key)!;
      return {
        key: criterion.key,
        label: criterion.label,
        status: verdict.status,
        score: verdictScore(verdict.status),
        evidence: verdict.quote,
        ...(criterion.excluded ? { disqualifier: true as const } : {}),
        ...(verdict.support ? { support: verdict.support } : {}),
      };
    }),
  };
  const confidence = { low: 30, medium: 60, high: 90 } as const;
  const rows = input.criteria.map((criterion) => {
    const verdict = byKey.get(criterion.key)!;
    return {
      criterionKey: criterion.key,
      label: criterion.label,
      status: verdict.status,
      score: verdictScore(verdict.status),
      weight: criterion.weight,
      evidence: verdict.quote,
      evidenceSource: verdict.source,
      confidence: verdict.confidence ? confidence[verdict.confidence] : null,
      missingReason: verdict.missing,
      quoteVerified: verdict.quoteVerified,
    };
  });
  return { projection, result, rows };
}
