import type { WebhookEvent } from "./events";

/**
 * Where an event says which job it is about, so an endpoint limited to jobs or
 * departments gets only its own. Every event declares one.
 *
 * - `data`: the payload names a job or an application (when it names neither,
 *   this occurrence is about no job).
 * - `offer`, `task`: looked up from the record the payload names.
 * - `import`: the jobs the import writes into.
 * - `run`: the application the automation run was about, if any.
 * - `none`: never about a job.
 */
export type JobSource = "data" | "offer" | "task" | "import" | "run" | "none";

export const JOB_SOURCES: Record<WebhookEvent, JobSource> = {
  "application.created": "data",
  "application.stage_changed": "data",
  "application.status_changed": "data",
  "application.hired": "data",
  "application.withdrawn": "data",
  "application.rejected": "data",
  "application.owner_changed": "data",
  "candidate.created": "none",
  "candidate.updated": "none",
  "candidate.referred": "data",
  // Names only the referral and the person; the job it was for is gone with it.
  "candidate.referral_deleted": "none",
  "candidate.tag_added": "none",
  "candidate.tag_removed": "none",
  "candidate.merged": "none",
  "candidate.message_received": "data",
  "candidate.request_created": "data",
  "candidate.request_decided": "data",
  "candidate.resume_updated": "none",
  "candidate.talent_consent_changed": "none",
  "interview.scheduled": "data",
  "interview.canceled": "data",
  "interview.completed": "data",
  "interview.rescheduled": "data",
  "interview.no_show": "data",
  "interview_invitation.created": "data",
  "interview_invitation.booked": "data",
  "interview_invitation.expired": "data",
  "interview_invitation.times_needed": "data",
  "offer.created": "data",
  "offer.sent": "data",
  "offer.accepted": "data",
  "offer.declined": "data",
  "offer.withdrawn": "data",
  "offer.expired": "data",
  "offer.approval_decided": "offer",
  "scorecard.submitted": "data",
  "feedback.requested": "data",
  "task.created": "data",
  "task.updated": "data",
  "task.completed": "data",
  "task.deleted": "task",
  "task.due": "task",
  "document.signature_sent": "data",
  "document.signature_changed": "data",
  "document.signature_voided": "data",
  "document_request.completed": "data",
  "job.published": "data",
  "job.updated": "data",
  "job.closed": "data",
  "job.approval_decided": "data",
  "criteria.published": "data",
  "evaluation.completed": "data",
  "evaluation.reviewed": "data",
  "evaluation_run.completed": "data",
  "email.delivery_failed": "data",
  "import.completed": "import",
  "import.undone": "import",
  "integration.state_changed": "none",
  "automation.run_failed": "run",
  "automation.paused": "run",
  "webhook.received": "none",
};
