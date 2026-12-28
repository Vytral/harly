/**
 * A failed step in plain words. Only codes and categories reach this: handler
 * and provider messages can carry names or response bodies and are not shown.
 */
export type RunProblem =
  | "notAuthorized"
  | "setup"
  | "unknownStep"
  | "recipient"
  | "scoreApproval"
  | "circuitOpen"
  | "rateLimited"
  | "integration"
  | "provider"
  | "missingRecord"
  | "confirmedFailed"
  | "unknownOutcome"
  | "unreadable"
  | "expired"
  | "parentMissing"
  | "chainLimit"
  | "eventData"
  | "other";

const BY_CODE: Record<string, RunProblem> = {
  ACTOR_NOT_AUTHORIZED: "notAuthorized",
  INVALID_ACTION_INPUT: "setup",
  INVALID_ACTION_TARGET: "setup",
  INVALID_SECRET_PLACEHOLDER: "setup",
  MISSING_BINDING_VALUE: "setup",
  UNKNOWN_DOCUMENT_VARIABLE: "setup",
  DOCUMENT_TEMPLATE_NOT_FOUND: "setup",
  UNKNOWN_ACTION_TOOL_VERSION: "unknownStep",
  WORKFLOW_DEFINITION_UNREADABLE: "unreadable",
  RUN_EXPIRED: "expired",
  PARENT_RUN_MISSING: "parentMissing",
  CHAIN_RUN_LIMIT: "chainLimit",
  EVENT_PAYLOAD_UNREADABLE: "eventData",
  RECIPIENT_NOT_ALLOWED: "recipient",
  RECIPIENT_REQUIRED: "recipient",
  ALERT_RECIPIENT_NOT_FOUND: "recipient",
  ALERT_RECIPIENT_NO_ACCESS: "recipient",
  SCORE_REJECTION_NEEDS_APPROVAL: "scoreApproval",
  CIRCUIT_OPEN: "circuitOpen",
  EXTERNAL_RATE_LIMITED: "rateLimited",
  WORKSPACE_EXTERNAL_RATE_LIMITED: "rateLimited",
  LINEAGE_EFFECT_BUDGET_EXHAUSTED: "rateLimited",
  CAL_NOT_CONFIGURED: "integration",
  PROVIDER_FAILURE: "provider",
  PROVIDER_TIMEOUT: "provider",
  TIMEOUT: "provider",
  CANDIDATE_NOT_FOUND: "missingRecord",
  CANDIDATE_REQUIRED: "missingRecord",
  APPLICATION_REQUIRED: "missingRecord",
  INTERVIEW_REQUIRED: "missingRecord",
  OFFER_REQUIRED: "missingRecord",
  DOCUMENT_REQUEST_NOT_FOUND: "missingRecord",
  NOT_FOUND: "missingRecord",
  OPERATOR_RECONCILIATION_FAILED: "confirmedFailed",
};

const BY_CATEGORY: Record<string, RunProblem> = {
  authorization: "notAuthorized",
  validation: "setup",
  configuration: "setup",
  not_found: "missingRecord",
  provider: "provider",
  network: "provider",
  policy: "other",
};

export function runProblem(input: {
  code: string;
  category?: string | null;
  uncertain?: boolean;
  usesIntegration?: boolean;
}): RunProblem {
  if (input.uncertain) return "unknownOutcome";
  return (
    BY_CODE[input.code] ??
    (input.category ? BY_CATEGORY[input.category] : undefined) ??
    (input.usesIntegration ? "integration" : "other")
  );
}

/** What a person can look at before recording the outcome of an uncertain step. */
export type UncertainCheck = "email" | "chat" | "request" | "record" | "other";

export function uncertainCheck(actionType: string): UncertainCheck {
  if (/^send_(email|offer|booking_link|scheduling_link|document_for_signature)$|^request_documents$/.test(actionType)) return "email";
  if (/^send_(slack|telegram|discord)$/.test(actionType)) return "chat";
  if (actionType === "http_request") return "request";
  if (actionType === "move_stage" || actionType === "set_status") return "record";
  return "other";
}
