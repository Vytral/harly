/**
 * The order of the entries that existed before the catalogue was split, as
 * clients and the builder have always seen it. Frozen: a new entry is not listed
 * here and follows these, sorted by id.
 */
export const LEGACY_ORDER = {
  /** The stored type enum and the plan schema. */
  actionTypes: [
    "move_stage", "set_status", "add_note", "add_tag", "remove_tag", "request_documents",
    "generate_document", "send_document_for_signature", "send_email", "send_booking_link",
    "send_slack", "send_telegram", "send_discord", "send_in_app_alert", "schedule_interview",
    "reschedule_interview", "cancel_interview", "create_offer", "send_offer", "create_task",
    "erase_candidate_data", "http_request", "ai_score", "ai_summarize", "ai_decide",
  ],
  /** Manifests (API, MCP, Harly AI) and the registry. */
  manifests: [
    "move_stage", "set_status", "ai_score", "erase_candidate_data", "add_note", "add_tag",
    "remove_tag", "request_documents", "generate_document", "send_document_for_signature",
    "schedule_interview", "reschedule_interview", "cancel_interview", "create_offer",
    "send_offer", "create_task", "send_slack", "send_telegram", "send_discord",
    "send_in_app_alert", "send_email", "send_booking_link", "http_request",
  ],
  /** The builder's action picker. */
  picker: [
    "move_stage", "set_status", "add_note", "add_tag", "remove_tag", "create_task",
    "send_slack", "send_email", "send_booking_link", "request_documents",
    "generate_document", "send_document_for_signature", "schedule_interview",
    "reschedule_interview", "cancel_interview", "http_request", "send_telegram",
    "send_discord", "send_in_app_alert", "create_offer", "send_offer", "ai_score",
    "erase_candidate_data", "ai_summarize", "ai_decide",
  ],
  triggers: [
    "application.created", "application.stage_changed", "application.status_changed",
    "application.hired", "application.rejected", "application.withdrawn", "offer.accepted",
    "offer.declined", "scorecard.submitted", "candidate.created", "candidate.updated",
    "interview.scheduled", "interview.rescheduled", "interview.completed",
    "interview.canceled", "task.completed", "job.published", "document.signature_sent",
    "document.signature_changed", "document.signature_voided", "evaluation.completed",
    "webhook.received",
  ],
  fields: [
    "candidate.firstName", "candidate.lastName", "candidate.email", "candidate.location",
    "candidate.source", "candidate.headline", "application.status", "application.stage",
    "application.jobId", "application.source", "job.title", "job.department", "job.location",
    "job.employmentType", "job.workplaceType", "job.seniority", "ai.score",
    "ai.recommendation", "ai.summary", "ai.tags", "trigger.jobId", "trigger.toStageId",
    "trigger.toStageName", "trigger.candidateId", "trigger.applicationId",
    "trigger.interview.id",
  ],
} as const;
