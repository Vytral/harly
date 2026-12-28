import type { ScoreFacts } from "@/lib/evaluation/score-facts";
import type { VerdictStatus } from "@/lib/evaluation/projection";

/** What the comparison and a decision's snapshot are made of. Client safe. */

export const MAX_COMPARED = 4;
export const MAX_RATIONALE_LENGTH = 4000;
/** Ratings this far apart on one criterion are marked for a conversation. */
export const RATING_SPREAD = 2;

export const DECISION_OUTCOMES = ["advance", "hold", "do_not_proceed", "hire"] as const;
export type DecisionOutcome = (typeof DECISION_OUTCOMES)[number];

export type Rating = { rater: string; rating: number };

export type Cell = {
  /** Null when there is no automatic verdict to show. */
  verdict: VerdictStatus | null;
  reviewed: boolean;
  quote: string | null;
  ratings: Rating[];
  spread: boolean;
};

export type Decision = {
  id: string;
  outcome: DecisionOutcome;
  /** Null when this viewer may not read it yet, or it was erased. */
  rationale: string | null;
  reason: string | null;
  by: string | null;
  at: string;
  seen: SnapshotRow[];
};

export type SnapshotRow = { label: string; private: boolean; cell: Cell };

export type ComparedPerson = {
  applicationId: string;
  candidateId: string;
  /** An alias when the workspace reviews without names. */
  name: string;
  masked: boolean;
  stage: string | null;
  /** Blind feedback keeps the score, verdicts and other ratings from this viewer. */
  hidden: boolean;
  /** Criteria version the automatic verdicts were given on. */
  version: number | null;
  facts: ScoreFacts | null;
  materialChanged: boolean;
  resumeChanged: boolean;
  /** Each scorecard's overall rating. */
  overall: { rater: string; rating: "strong" | "mixed" | "weak" }[];
  decisions: Decision[];
  /** Changes when anything shown about this person does. */
  digest: string;
};

export type ComparedCriterion = {
  id: string;
  label: string;
  private: boolean;
  /** Set when versions word this criterion differently: the rows are not comparable. */
  versions: number[] | null;
  /** By `applicationId`; null when their criteria version does not have it. */
  cells: Record<string, Cell | null>;
};

export type Comparison = {
  jobId: string;
  people: ComparedPerson[];
  criteria: ComparedCriterion[];
  /** The people were scored on different criteria versions. */
  mixedVersions: boolean;
  /** More people were asked for than can be compared. */
  truncated: boolean;
};
