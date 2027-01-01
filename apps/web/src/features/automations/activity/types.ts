/** What the activity screens receive. Client safe: ids and catalogue codes, no stored payloads. */
import type { ConditionNode } from "../schema";

export const RUN_STATE_FILTERS = [
  "running",
  "waiting",
  "succeeded",
  "failed",
  "uncertain",
  "cancelled",
  "stopped",
] as const;
export type RunStateFilter = (typeof RUN_STATE_FILTERS)[number];

export const BULK_RETRY_LIMIT = 100;

export const AUTOMATION_TABS = ["automations", "activity", "attention"] as const;
export type AutomationTab = (typeof AUTOMATION_TABS)[number];

export type RetryMode = "same" | "current";

export type RetryRefusal =
  | "notFailed"
  | "uncertain"
  | "alreadyRetried"
  | "workflowDeleted"
  | "workflowOff"
  | "recordGone"
  | "recordMerged"
  | "outsideAccess"
  | "changedBefore"
  | "triggerChanged"
  | "noFailedStep"
  | "notRetryable"
  | "occurrenceGone"
  | "legacy"
  | "effectRepeats";

export type RunSubject =
  /** The run is about no record, such as a webhook. */
  | { kind: "none" }
  /** Outside the viewer's access: nothing about it is named. */
  | { kind: "restricted" }
  /** Erased, anonymized or deleted. */
  | { kind: "removed" }
  | {
      kind: "record";
      candidate: { id: string; name: string } | null;
      job: { id: string; title: string } | null;
    };

export type Acknowledgement = { at: string; byName: string | null };

export type RunListItem = {
  id: string;
  workflowId: string;
  workflowName: string;
  state: string;
  triggerEvent: string;
  startedAt: string;
  subject: RunSubject;
  /** The step the run stopped at: an action type or a node kind. */
  step: string | null;
  errorCode: string | null;
  errorCategory: string | null;
  acknowledged: Acknowledgement | null;
};

export type RunListPage = { items: RunListItem[]; nextCursor: string | null };

export type RunStepView = {
  id: string;
  nodeId: string;
  /** `action`, `condition`, `delay`, `approval`, `wait`. */
  kind: string;
  actionType: string | null;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  attempts: { number: number; status: string; errorCode: string | null; startedAt: string }[];
  error: { code: string; category: string | null } | null;
  /** Why a step that succeeded did nothing, or left people out. Codes and counts only. */
  outcome: { skipped: string | null; noAccess: number; withheld: number } | null;
  condition: { tree: ConditionNode[]; matched: boolean | null } | null;
  wait: { kind: string; eventName: string | null; until: string | null; durationMs: number | null } | null;
  approval: {
    eligibleIds: string[];
    eligible: string[];
    votes: { name: string | null; decision: string; at: string }[];
  } | null;
};

export type RetryOption = { allowed: true } | { allowed: false; reason: RetryRefusal };

export type RunDetail = {
  id: string;
  workflowId: string;
  workflowName: string;
  state: string;
  triggerEvent: string;
  version: number;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  subject: RunSubject;
  /** `run.error`: a hold or stop code, or the code of the failed step. */
  errorCode: string | null;
  acknowledged: Acknowledgement | null;
  retryOfRunId: string | null;
  retriedAsRunId: string | null;
  steps: RunStepView[];
  retry: Record<RetryMode, RetryOption>;
};
