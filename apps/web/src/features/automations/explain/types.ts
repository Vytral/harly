/** Shapes of the dry run and of "Why didn't it run?". Client-safe. */
import type { Operator } from "../schema";

export type Params = Record<string, string | number>;

/** A translated statement: `features.automations.explain.reasons.<code>`. */
export type Reason = { code: string; params?: Params };

export type ClauseResult = "yes" | "no" | "unknown" | "hidden";

/**
 * `missing_field`: nothing of that name exists. `no_record`: the run has no such
 * record. `empty`: the field exists and holds nothing.
 */
export type FoundValue = {
  state: "value" | "empty" | "missing_field" | "no_record" | "hidden";
  text?: string;
  /** Set by an earlier step of the test, not read from the record. */
  simulated?: boolean;
};

export type Clause =
  | { kind: "leaf"; field: string; op: Operator; expected: string; found: FoundValue; result: ClauseResult }
  | { kind: "and" | "or"; result: ClauseResult; children: Clause[] }
  | { kind: "not"; result: ClauseResult; child: Clause };

export type FilterClause = { key: string; expected: string; found: FoundValue; result: "yes" | "no" };

export type MessagePreview = { to?: string; subject?: string; body?: string };

export type ActionOutcome = "run" | "skip" | "fail" | "wait" | "stop";

export type ActionExplanation = {
  outcome: ActionOutcome;
  reasons: Reason[];
  /** Inputs as resolved; `key` is the field key of the builder. */
  values: { key: string; text: string }[];
  message?: MessagePreview;
  /** Names of the people concerned, when the step tells or asks someone. */
  recipients?: string[];
  until?: string;
};

export type TestStep = {
  nodeId: string;
  name: string | null;
  type: "trigger" | "condition" | "action" | "delay" | "approval" | "wait" | "end";
  actionType?: string;
  status: "run" | "skip" | "fail" | "wait" | "stop" | "matched" | "not_matched" | "not_reached" | "hidden" | "needs_fixture";
  reasons: Reason[];
  at?: string;
  until?: string;
  action?: ActionExplanation;
  clauses?: Clause[];
};

export type DefinitionInfo = {
  source: "draft" | "published";
  engine: 1 | 2;
  version: number | null;
  /** Null when nothing is published. */
  matchesPublished: boolean | null;
};

export type SubjectInfo = {
  kind: "event" | "candidate" | "sample" | "webhook";
  candidateName?: string;
  jobTitle?: string;
  /** When the past event happened. */
  at?: string;
};

export type TestResult = {
  definition: DefinitionInfo;
  subject: SubjectInfo;
  /** Things about the workflow as a whole that would keep it from running. */
  notices: Reason[];
  trigger: { matched: boolean; clauses: FilterClause[] };
  steps: TestStep[];
  terminal: "succeeded" | "completed_with_warnings" | "stopped" | "failed" | "uncertain" | "cancelled" | "needs_fixture" | "invalid" | "not_started";
  errors: string[];
};

export type PastEvent = {
  id: string;
  at: string;
  candidateName: string | null;
  jobTitle: string | null;
};

export type PastEventPage = { items: PastEvent[]; nextCursor: string | null };

export type CheckState = "ok" | "blocked" | "unknown";

export type Check = { id: string; state: CheckState; reason: Reason };

export type WhyNotResult = {
  answer: "ran" | "blocked" | "unknown";
  checks: Check[];
  run?: { id: string; status: string; at: string };
  /** The version that was in force, when it is known. */
  version: number | null;
  /** Conditions evaluated with today's data; values at the time are not stored. */
  clauses?: Clause[];
};
