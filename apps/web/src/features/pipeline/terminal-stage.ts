import {
  applicationStatusForStage,
  type StageKindSource,
} from "@harly/db/stage-kind";

/** The decision a terminal stage stands for. */
export type TerminalOutcome = "hired" | "rejected" | "withdrawn";

/**
 * Whether moving into this stage is really a decision (hire, reject, withdraw).
 * Such destinations never move silently: rejecting needs a reason and an email
 * choice, hiring and withdrawing need a confirmation, and all of them go through
 * the status path, not the stage-move path. Decided by the stored stage kind.
 */
export function terminalOutcomeOfStage(stage: StageKindSource): TerminalOutcome | null {
  const outcome = applicationStatusForStage(stage);
  return outcome === "active" ? null : outcome;
}
