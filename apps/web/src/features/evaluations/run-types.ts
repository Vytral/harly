/** Shapes of re-evaluation runs, safe to import in the browser. */

/** `user` paused it; the others are why Harly stopped it. */
export type PauseReason = "user" | "limit" | "forbidden" | "ai_unavailable" | "ai_failing";
export type SkipReason = "gone" | "closed";
export type FailReason = "error" | "interrupted";
export type CancelReason = "canceled" | "superseded";

/** `rate` fills in missing or outdated scores; `reevaluate` redoes the chosen ones. */
export type RunKind = "reevaluate" | "rate";

export type RunStatus = "queued" | "running" | "paused" | "completed" | "canceled";

export type RunSummary = {
  id: string;
  kind: RunKind;
  status: RunStatus;
  pauseReason: PauseReason | null;
  cancelReason: CancelReason | null;
  engine: "rules" | "ai";
  modelId: string | null;
  /** Null when the job had no published criteria. */
  rubricVersion: number | null;
  includeClosed: boolean;
  total: number;
  counts: {
    /** Evaluated again, with a new result. */
    done: number;
    unchanged: number;
    failed: number;
    skipped: number;
    /** Candidates deleted or anonymized since the run started. */
    removed: number;
    /** Not evaluated yet. */
    waiting: number;
    canceled: number;
  };
  /** Of `done` and `unchanged`, scored by the rules because the AI call failed. */
  fellBack: number;
  usedTokens: number;
  estimatedTokens: number | null;
  startedBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type RunProblem = {
  applicationId: string;
  /** Null when the viewer may not see candidates, or the candidate is gone. */
  name: string | null;
  candidateId: string | null;
  status: "failed" | "skipped";
  reason: SkipReason | FailReason;
};

export type RunProblems = { items: RunProblem[]; total: number };

export type Range = { min: number; max: number };

export type RunEstimate = {
  /** Applications the run would evaluate. */
  people: number;
  engine: "rules" | "ai";
  modelId: string | null;
  /** Null when the job has no published criteria. */
  rubricVersion: number | null;
  /** Includes the second call that checks the quoted evidence. */
  aiCalls: Range;
  /** `history`: from recent calls of this model. `assumed`: no calls to go by. */
  tokens: Range & { basis: "history" | "assumed" };
  /** Null without a monthly limit, or when the run uses the rules. */
  budget: { limit: number; used: number; left: number } | null;
  activeRunId: string | null;
};

export type RunRefusal =
  | "forbidden"
  | "not_found"
  | "active"
  | "nothing"
  | "limit"
  | "superseded";

export type RunActionResult<T = object> =
  | ({ ok: true } & T)
  | { ok: false; reason: RunRefusal };

export const RUN_PROBLEMS_PAGE = 50;
