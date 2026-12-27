import "server-only";

import { z } from "zod";

const entitySchema = z.record(z.string(), z.unknown());

/*
 * Events added in 0.7.0 are strict: ids, codes, counts and timestamps only, so
 * no name, address, free text or score can travel with them.
 */
const id = z.string().min(1).max(200);
/** A machine value such as a status or a reason, never prose. */
const code = z.string().regex(/^[a-z0-9_.-]{1,80}$/i);
const count = z.number().int().nonnegative();
const at = z.iso.datetime({ offset: true });
const ref = z.strictObject({ id });
const version = z.number().int().positive();

const invitation = {
  invitationId: id,
  applicationId: id,
  candidateId: id,
  jobId: id,
  expiresAt: at,
};
const candidateRequest = z.strictObject({
  requestId: id,
  // Accommodation is a contact channel, never a stored request or an event.
  kind: z.enum(["deadline_extension", "offer_counter", "offer_accept_intent"]),
  applicationId: id,
  offerId: id.optional(),
  interviewId: id.optional(),
});
const tagChange = z.strictObject({ candidate: ref, tagId: id });
const importOutcome = { runId: id, source: code };
const payloadSchemas = {
  "application.created": z.object({ application: entitySchema }).passthrough(),
  "application.stage_changed": z
    .object({
      application: entitySchema,
      fromStageId: z.string().nullable().optional(),
      toStageId: z.string().optional(),
      status: z.string().optional(),
    })
    .passthrough(),
  "application.status_changed": z
    .object({
      application: entitySchema,
      fromStatus: z.string(),
      toStatus: z.string(),
    })
    .passthrough(),
  "application.hired": z.object({ application: entitySchema }).passthrough(),
  "application.withdrawn": z.object({ application: entitySchema }).passthrough(),
  "application.rejected": z.object({ application: entitySchema }).passthrough(),
  "candidate.created": z.object({ candidate: entitySchema }).passthrough(),
  "candidate.updated": z.object({ candidate: entitySchema }).passthrough(),
  "candidate.referred": z.object({ referral: entitySchema }).passthrough(),
  "candidate.referral_deleted": z
    .object({ referralId: z.string(), candidateId: z.string() })
    .passthrough(),
  "interview.scheduled": z.object({ interview: entitySchema }).passthrough(),
  "interview.rescheduled": z.object({ interview: entitySchema }).passthrough(),
  "interview.completed": z.object({ interview: entitySchema }).passthrough(),
  "interview.canceled": z.object({ interview: entitySchema }).passthrough(),
  "interview.no_show": z.object({ interview: entitySchema }).passthrough(),
  "job.published": z.object({ job: entitySchema }).passthrough(),
  "job.updated": z.object({ job: entitySchema }).passthrough(),
  "job.closed": z.object({ job: entitySchema }).passthrough(),
  "offer.created": z.object({ offer: entitySchema, application: entitySchema, candidate: entitySchema, job: entitySchema }).passthrough(),
  "offer.sent": z.object({ offer: entitySchema, application: entitySchema, candidate: entitySchema, job: entitySchema }).passthrough(),
  "offer.accepted": z.object({ offer: entitySchema, application: entitySchema, candidate: entitySchema, job: entitySchema }).passthrough(),
  "offer.declined": z.object({ offer: entitySchema, application: entitySchema, candidate: entitySchema, job: entitySchema }).passthrough(),
  "offer.withdrawn": z.object({ offer: entitySchema, application: entitySchema, candidate: entitySchema, job: entitySchema }).passthrough(),
  "offer.expired": z.object({ offer: entitySchema, application: entitySchema, candidate: entitySchema, job: entitySchema }).passthrough(),
  "scorecard.submitted": z
    .object({ scorecard: entitySchema, candidate: entitySchema })
    .passthrough(),
  "task.created": z.object({ task: entitySchema }).passthrough(),
  "task.updated": z.object({ task: entitySchema }).passthrough(),
  "task.completed": z.object({ task: entitySchema }).passthrough(),
  "task.deleted": z.object({ task: entitySchema }).passthrough(),
  "document.signature_sent": z
    .object({
      document: entitySchema,
      status: z.string().optional(),
      provider: z.string().optional(),
      application: entitySchema.optional(),
      candidate: entitySchema.optional(),
    })
    .passthrough(),
  "document.signature_changed": z
    .object({
      document: entitySchema,
      status: z.string(),
      provider: z.string().optional(),
      application: entitySchema.optional(),
      candidate: entitySchema.optional(),
    })
    .passthrough(),
  "document.signature_voided": z
    .object({
      document: entitySchema,
      status: z.string().optional(),
      provider: z.string().optional(),
      reason: z.string().optional(),
      application: entitySchema.optional(),
      candidate: entitySchema.optional(),
    })
    .passthrough(),
  "evaluation.completed": z
    .object({
      application: entitySchema,
      candidate: entitySchema,
      evaluation: z
        .object({
          id: z.string(),
          // Null when there is not enough information to score.
          score: z.number().nullable(),
          // A metric separate from the score; its meaning is the basis.
          evidenceCoverage: z.number().nullable().optional(),
          evidenceCoverageBasis: z.string().nullable().optional(),
          recommendation: z.string(),
          source: z.string().optional(),
        })
        .passthrough(),
    })
    .passthrough(),
  "webhook.received": z
    .object({
      eventId: z.string().min(1),
      endpointId: z.string().min(1),
      externalEventId: z.string().min(1),
      payload: entitySchema,
    })
    .passthrough(),
  "email.delivery_failed": z.strictObject({
    outboxId: id,
    kind: code,
    problem: z.enum(["failed", "bounced", "complained"]),
    candidateId: id.optional(),
    applicationId: id.optional(),
  }),
  "interview_invitation.created": z.strictObject(invitation),
  "interview_invitation.booked": z.strictObject({ ...invitation, interviewId: id, startsAt: at }),
  "interview_invitation.expired": z.strictObject({ ...invitation, reason: code }),
  "interview_invitation.revoked": z.strictObject({ ...invitation, reason: code }),
  "interview_invitation.times_needed": z.strictObject({
    ...invitation,
    reason: z.enum(["no_slots", "candidate_note"]),
  }),
  "task.due": z.strictObject({
    task: z.strictObject({
      id,
      kind: z.enum(["task", "follow_up"]),
      ownerId: id.nullable(),
      dueDate: z.union([z.iso.date(), at]),
    }),
    candidate: ref.optional(),
    application: ref.optional(),
  }),
  "feedback.requested": z.strictObject({
    application: ref,
    candidate: ref,
    reviewerIds: z.array(id),
    dueAt: at.nullable(),
  }),
  "candidate.merged": z.strictObject({ candidate: ref, mergedCandidateId: id }),
  "bulk_operation.finished": z.strictObject({
    operation: z.strictObject({ id, action: code }),
    succeeded: count,
    failed: count,
    skipped: count,
  }),
  "candidate.message_received": z.strictObject({
    candidate: ref,
    application: ref.optional(),
    threadId: id,
    messageId: id,
  }),
  "candidate.request_created": candidateRequest,
  "candidate.request_decided": candidateRequest,
  "candidate.resume_updated": z.strictObject({ candidateId: id, fileId: id }),
  "candidate.talent_consent_changed": z.strictObject({
    candidateId: id,
    granted: z.boolean(),
    expiresAt: at.optional(),
  }),
  "evaluation.reviewed": z.strictObject({
    application: ref,
    candidate: ref,
    job: ref,
    evaluation: ref,
    criterionKey: code.optional(),
    action: z.enum(["confirm", "override"]),
  }),
  "criteria.published": z.strictObject({
    job: ref,
    rubric: z.strictObject({ id, version }),
    actorId: id,
  }),
  "evaluation_run.completed": z.strictObject({
    job: ref,
    runId: id,
    total: count,
    failed: count,
    fellBack: count,
  }),
  "hiring_decision.recorded": z.strictObject({
    application: ref,
    candidate: ref,
    job: ref,
    decisionId: id,
    outcome: code,
  }),
  "application.owner_changed": z.strictObject({
    application: ref,
    fromOwnerId: id.nullable(),
    toOwnerId: id.nullable(),
  }),
  "candidate.tag_added": tagChange,
  "candidate.tag_removed": tagChange,
  "candidate.note_added": z.strictObject({
    candidate: ref,
    noteId: id,
    mentionedUserIds: z.array(id),
  }),
  "document_request.completed": z.strictObject({
    application: ref,
    candidate: ref,
    packageId: id,
  }),
  "offer.approval_decided": z.strictObject({
    offer: ref,
    decision: z.enum(["approved", "rejected"]),
  }),
  "job.approval_decided": z.strictObject({
    job: ref,
    decision: z.enum(["approved", "rejected"]),
  }),
  "automation.run_failed": z.strictObject({ workflowId: id, runId: id.optional(), errorCode: code }),
  "automation.paused": z.strictObject({ workflowId: id, runId: id.optional(), errorCode: code }),
  "import.completed": z.strictObject({
    ...importOutcome,
    created: count,
    linked: count,
    skipped: count,
    failed: count,
    jobIds: z.array(id),
  }),
  "import.undone": z.strictObject({ ...importOutcome, removed: count, kept: count }),
  "integration.state_changed": z.strictObject({
    integration: code,
    from: code,
    to: code,
    reason: code,
  }),
  "webhook_endpoint.paused": z.strictObject({ endpointId: id, failures: count }),
} as const;

export const DOMAIN_EVENTS = {
  APPLICATION_CREATED: "application.created",
  APPLICATION_STAGE_CHANGED: "application.stage_changed",
  APPLICATION_STATUS_CHANGED: "application.status_changed",
  APPLICATION_HIRED: "application.hired",
  APPLICATION_WITHDRAWN: "application.withdrawn",
  APPLICATION_REJECTED: "application.rejected",
  CANDIDATE_CREATED: "candidate.created",
  CANDIDATE_UPDATED: "candidate.updated",
  CANDIDATE_REFERRED: "candidate.referred",
  CANDIDATE_REFERRAL_DELETED: "candidate.referral_deleted",
  INTERVIEW_SCHEDULED: "interview.scheduled",
  INTERVIEW_CANCELED: "interview.canceled",
  INTERVIEW_COMPLETED: "interview.completed",
  INTERVIEW_RESCHEDULED: "interview.rescheduled",
  INTERVIEW_NO_SHOW: "interview.no_show",
  JOB_PUBLISHED: "job.published",
  JOB_UPDATED: "job.updated",
  JOB_CLOSED: "job.closed",
  OFFER_CREATED: "offer.created",
  OFFER_SENT: "offer.sent",
  OFFER_ACCEPTED: "offer.accepted",
  OFFER_DECLINED: "offer.declined",
  OFFER_WITHDRAWN: "offer.withdrawn",
  OFFER_EXPIRED: "offer.expired",
  SCORECARD_SUBMITTED: "scorecard.submitted",
  TASK_CREATED: "task.created",
  TASK_UPDATED: "task.updated",
  TASK_COMPLETED: "task.completed",
  TASK_DELETED: "task.deleted",
  DOCUMENT_SIGNATURE_SENT: "document.signature_sent",
  DOCUMENT_SIGNATURE_CHANGED: "document.signature_changed",
  DOCUMENT_SIGNATURE_VOIDED: "document.signature_voided",
  EVALUATION_COMPLETED: "evaluation.completed",
  WEBHOOK_RECEIVED: "webhook.received",
  EMAIL_DELIVERY_FAILED: "email.delivery_failed",
  INTERVIEW_INVITATION_CREATED: "interview_invitation.created",
  INTERVIEW_INVITATION_BOOKED: "interview_invitation.booked",
  INTERVIEW_INVITATION_EXPIRED: "interview_invitation.expired",
  INTERVIEW_INVITATION_REVOKED: "interview_invitation.revoked",
  INTERVIEW_INVITATION_TIMES_NEEDED: "interview_invitation.times_needed",
  TASK_DUE: "task.due",
  FEEDBACK_REQUESTED: "feedback.requested",
  CANDIDATE_MERGED: "candidate.merged",
  BULK_OPERATION_FINISHED: "bulk_operation.finished",
  CANDIDATE_MESSAGE_RECEIVED: "candidate.message_received",
  CANDIDATE_REQUEST_CREATED: "candidate.request_created",
  CANDIDATE_REQUEST_DECIDED: "candidate.request_decided",
  CANDIDATE_RESUME_UPDATED: "candidate.resume_updated",
  CANDIDATE_TALENT_CONSENT_CHANGED: "candidate.talent_consent_changed",
  EVALUATION_REVIEWED: "evaluation.reviewed",
  CRITERIA_PUBLISHED: "criteria.published",
  EVALUATION_RUN_COMPLETED: "evaluation_run.completed",
  HIRING_DECISION_RECORDED: "hiring_decision.recorded",
  APPLICATION_OWNER_CHANGED: "application.owner_changed",
  CANDIDATE_TAG_ADDED: "candidate.tag_added",
  CANDIDATE_TAG_REMOVED: "candidate.tag_removed",
  CANDIDATE_NOTE_ADDED: "candidate.note_added",
  DOCUMENT_REQUEST_COMPLETED: "document_request.completed",
  OFFER_APPROVAL_DECIDED: "offer.approval_decided",
  JOB_APPROVAL_DECIDED: "job.approval_decided",
  AUTOMATION_RUN_FAILED: "automation.run_failed",
  AUTOMATION_PAUSED: "automation.paused",
  IMPORT_COMPLETED: "import.completed",
  IMPORT_UNDONE: "import.undone",
  INTEGRATION_STATE_CHANGED: "integration.state_changed",
  WEBHOOK_ENDPOINT_PAUSED: "webhook_endpoint.paused",
} as const;

export const REALTIME_EVENTS = {
  DOMAIN_INVALIDATE: "domain.invalidate",
  NOTIFICATIONS_INVALIDATE: "notifications.invalidate",
  INBOX_INVALIDATE: "inbox.invalidate",
  DASHBOARD_INVALIDATE: "dashboard.invalidate",
} as const;

export type DomainEventName =
  (typeof DOMAIN_EVENTS)[keyof typeof DOMAIN_EVENTS];
export type RealtimeEventName =
  (typeof REALTIME_EVENTS)[keyof typeof REALTIME_EVENTS];

export const EVENT_REGISTRY: Record<
  DomainEventName,
  {
    eventVersion: number;
    schemaVersion: number;
    durable: boolean;
    realtime: boolean;
    payload: z.ZodType<Record<string, unknown>>;
  }
> = Object.fromEntries(
  Object.values(DOMAIN_EVENTS).map((name) => [
    name,
    {
      eventVersion: 1,
      schemaVersion: 1,
      durable: true,
      realtime: name !== DOMAIN_EVENTS.WEBHOOK_RECEIVED,
      payload: payloadSchemas[name],
    },
  ]),
) as unknown as Record<DomainEventName, (typeof EVENT_REGISTRY)[DomainEventName]>;

export function isDomainEventName(value: string): value is DomainEventName {
  return Object.values(DOMAIN_EVENTS).includes(value as DomainEventName);
}

export function assertDomainEventPayload(
  name: DomainEventName,
  payload: unknown,
): Record<string, unknown> {
  return EVENT_REGISTRY[name].payload.parse(payload);
}
