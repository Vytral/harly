/**
 * Whether a candidate is emailed about their application. Pure: `decide()` loads
 * the facts. `legacy` is a workspace that never chose a rule and behaves as 0.6.4.
 */

export type Surface =
  | "dashboard"
  | "api"
  | "mcp"
  | "automation"
  | "ai_chat"
  | "portal"
  | "system";

export type CandidateChoice = "send" | "skip" | "default";

/** A rule someone chose, on a workspace, a job or a stage. */
export type StageEmailSetting = "never" | "ask" | "automatic";
export type StageEmailMode = StageEmailSetting | "legacy";

export type SkipReason =
  | "policy_never"
  | "stage_off"
  | "not_forward"
  | "offer_not_sent"
  | "needs_choice"
  | "caller_skipped"
  | "no_address"
  | "suppressed"
  /** The rejection email was cancelled, so nothing may give the news away. */
  | "rejection_not_told"
  | "not_applicable";

export type ApplicationStatus = "active" | "hired" | "rejected" | "withdrawn";

export type EmailVerdict =
  | { send: true; askUser: false }
  | { send: false; reason: SkipReason; askUser: boolean };

export function effectiveStageMode(input: {
  stage: StageEmailSetting | null;
  job: StageEmailSetting | null;
  workspace: StageEmailSetting | null;
}): StageEmailMode {
  return input.stage ?? input.job ?? input.workspace ?? "legacy";
}

const no = (reason: SkipReason, askUser = false): EmailVerdict => ({
  send: false,
  reason,
  askUser,
});
const yes: EmailVerdict = { send: true, askUser: false };

/** What `choice: "default"` means on a surface, in a mode that is not `never`. */
function sendsByDefault(mode: StageEmailMode, surface: Surface): boolean {
  if (surface === "ai_chat" || mode === "ask") return false;
  return mode === "automatic" || surface !== "dashboard";
}

/** The stage-update email of a move, or of a reactivation (`previousStatus` not active). */
export function resolveStageEmail(input: {
  mode: StageEmailMode;
  surface: Surface;
  choice: CandidateChoice;
  hasAddress: boolean;
  stageEnabled: boolean;
  previousStatus: ApplicationStatus;
  fromOrder: number | null;
  toOrder: number;
  /** The destination is an offer stage and no offer has been sent. */
  offerPending: boolean;
}): EmailVerdict {
  const { mode, surface, choice } = input;
  if (!input.hasAddress) return no("no_address");
  if (!input.stageEnabled) return no("stage_off");
  const reactivating = input.previousStatus !== "active";
  if (!reactivating && (input.fromOrder === null || input.toOrder <= input.fromOrder)) {
    return no("not_forward");
  }
  if (choice === "skip") return no("caller_skipped");
  if (mode === "never") return no("policy_never");
  if (choice === "send") return yes;
  const ask = surface === "dashboard" && mode !== "automatic";
  // Reaching a candidate again after a decision is always somebody's choice.
  if (reactivating) return no("needs_choice", surface === "dashboard");
  if (mode !== "legacy" && input.offerPending) return no("offer_not_sent");
  if (!sendsByDefault(mode, surface)) return no("needs_choice", ask);
  return input.offerPending ? no("offer_not_sent") : yes;
}

/**
 * The rejection email, which no stage rule governs. A `default` rejection sends
 * only where the caller's surface did so before (REST `/reject` and the
 * set-status step); a move into a rejected stage never does.
 */
export function resolveRejectionEmail(input: {
  surface: Surface;
  choice: CandidateChoice;
  hasAddress: boolean;
  previousStatus: ApplicationStatus;
  /** Expressed as a move into a rejected stage. */
  viaMove: boolean;
}): EmailVerdict {
  if (input.previousStatus === "rejected") return no("not_applicable");
  if (!input.hasAddress) return no("no_address");
  if (input.choice === "skip") return no("caller_skipped");
  if (input.choice === "send") return yes;
  if (!input.viaMove && (input.surface === "api" || input.surface === "automation")) return yes;
  return no("needs_choice", input.surface === "dashboard" && !input.viaMove);
}
