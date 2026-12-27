import type { ActionType } from "./schema";

/**
 * A rejection whose email is delayed must not be given away by an automation.
 * Each action says whether the candidate could notice it: `visible` waits for
 * the notice, `internal` only reaches the team, and `email` depends on whether
 * the step writes to the candidate or to a teammate.
 */
export const ACTION_CANDIDATE_VISIBILITY: Record<ActionType, "visible" | "internal" | "email"> = {
  // Portal status and candidate emails.
  move_stage: "visible",
  set_status: "visible",
  // Portal requests and invitations.
  request_documents: "visible",
  send_document_for_signature: "visible",
  // Calendar invitations and emails to the candidate.
  schedule_interview: "visible",
  reschedule_interview: "visible",
  cancel_interview: "visible",
  send_offer: "visible",
  erase_candidate_data: "visible",
  // Calls any endpoint, which may well write to the candidate.
  http_request: "visible",
  send_email: "email",
  send_booking_link: "email",
  // Records the candidate has no view of, and messages to the team.
  add_note: "internal",
  add_tag: "internal",
  remove_tag: "internal",
  generate_document: "internal",
  create_offer: "internal",
  create_task: "internal",
  send_slack: "internal",
  send_telegram: "internal",
  send_discord: "internal",
  send_in_app_alert: "internal",
  ai_score: "internal",
  ai_summarize: "internal",
  ai_decide: "internal",
};

/** Stored as the run's `error`, and translated by the run timeline. */
export const REJECTION_HOLD_CODES = {
  waiting: "WAITING_FOR_REJECTION_NOTICE",
  cancelled: "REJECTION_EMAIL_CANCELLED",
  withdrawn: "REJECTION_WITHDRAWN",
} as const;
