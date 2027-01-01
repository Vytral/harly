import "server-only";

import type { DomainEventName } from "@/server/events/registry";

/**
 * Domain events that may reach customers' webhooks once something emits them.
 * `planned` events are not subscribable, listed or delivered; the change that
 * starts emitting one marks it `live` and adds its `labels.webhooks.events`
 * translations.
 */
export const ADDED_WEBHOOK_EVENTS = {
  "application.owner_changed": { status: "live", label: "Application owner changed" },
  "automation.paused": { status: "live", label: "Automation paused" },
  "automation.run_failed": { status: "live", label: "Automation run failed" },
  "candidate.merged": { status: "live", label: "Candidates merged" },
  "candidate.message_received": { status: "live", label: "Candidate message received" },
  "candidate.request_created": { status: "live", label: "Candidate request created" },
  "candidate.request_decided": { status: "live", label: "Candidate request decided" },
  "candidate.resume_updated": { status: "live", label: "Candidate resume updated" },
  "candidate.tag_added": { status: "live", label: "Candidate tag added" },
  "candidate.tag_removed": { status: "live", label: "Candidate tag removed" },
  "candidate.talent_consent_changed": { status: "live", label: "Talent pool consent changed" },
  "criteria.published": { status: "live", label: "Evaluation criteria published" },
  "document_request.completed": { status: "live", label: "Document request completed" },
  "email.delivery_failed": { status: "live", label: "Email delivery failed" },
  "evaluation.reviewed": { status: "live", label: "Evaluation reviewed" },
  "evaluation_run.completed": { status: "live", label: "Evaluation run completed" },
  "feedback.requested": { status: "live", label: "Feedback requested" },
  "import.completed": { status: "live", label: "Import completed" },
  "import.undone": { status: "live", label: "Import undone" },
  "integration.state_changed": { status: "live", label: "Integration state changed" },
  "interview_invitation.booked": { status: "live", label: "Interview invitation booked" },
  "interview_invitation.created": { status: "live", label: "Interview invitation created" },
  "interview_invitation.expired": { status: "live", label: "Interview invitation expired" },
  "interview_invitation.times_needed": { status: "live", label: "Interview times needed" },
  "job.approval_decided": { status: "live", label: "Job approval decided" },
  "offer.approval_decided": { status: "live", label: "Offer approval decided" },
  "task.due": { status: "live", label: "Task due" },
} as const satisfies Partial<Record<DomainEventName, { status: "planned" | "live"; label: string }>>;

/** Never sent to webhooks. */
export const INTERNAL_ONLY_EVENTS = [
  // The outcome, and why an invitation was withdrawn, can name a rejection the
  // candidate has not been told about.
  "hiring_decision.recorded",
  "interview_invitation.revoked",
  // Team activity and progress of the product itself.
  "bulk_operation.finished",
  "candidate.note_added",
  "webhook_endpoint.paused",
] as const satisfies readonly DomainEventName[];

type Added = typeof ADDED_WEBHOOK_EVENTS;
type LiveAddedEvent = {
  [K in keyof Added]: "live" extends Added[K]["status"] ? K : never;
}[keyof Added];

const liveAddedEvents = Object.entries(ADDED_WEBHOOK_EVENTS).filter(
  ([, event]) => (event.status as string) === "live",
);

/**
 * Registry of outbound webhook event types. An event here is subscribable in
 * the dashboard and emittable from the domain layer.
 */
const ESTABLISHED_WEBHOOK_EVENTS = [
  "application.created",
  "application.stage_changed",
  "application.status_changed",
  "application.hired",
  "application.withdrawn",
  "application.rejected",
  "candidate.created",
  "candidate.updated",
  "candidate.referred",
  "candidate.referral_deleted",
  "interview.scheduled",
  "interview.canceled",
  "interview.completed",
  "interview.rescheduled",
  "interview.no_show",
  "offer.created",
  "offer.sent",
  "offer.accepted",
  "offer.declined",
  "offer.withdrawn",
  "offer.expired",
  "scorecard.submitted",
  "task.created",
  "task.updated",
  "task.completed",
  "task.deleted",
  "document.signature_sent",
  "document.signature_changed",
  "document.signature_voided",
  "job.published",
  "job.updated",
  "job.closed",
  "evaluation.completed",
  "webhook.received",
] as const;

export type WebhookEvent = (typeof ESTABLISHED_WEBHOOK_EVENTS)[number] | LiveAddedEvent;

export const WEBHOOK_EVENTS: readonly WebhookEvent[] = [
  ...ESTABLISHED_WEBHOOK_EVENTS,
  ...liveAddedEvents.map(([name]) => name as LiveAddedEvent),
];

const ESTABLISHED_LABELS: Record<(typeof ESTABLISHED_WEBHOOK_EVENTS)[number], string> = {
  "application.created": "Application submitted",
  "application.stage_changed": "Application moved stage",
  "application.status_changed": "Application status changed",
  "application.hired": "Candidate hired",
  "application.withdrawn": "Application withdrawn",
  "application.rejected": "Application rejected",
  "candidate.created": "Candidate created",
  "candidate.updated": "Candidate updated",
  "candidate.referred": "Candidate referred",
  "candidate.referral_deleted": "Candidate referral deleted",
  "interview.scheduled": "Interview scheduled",
  "interview.canceled": "Interview canceled",
  "interview.completed": "Interview completed",
  "interview.rescheduled": "Interview rescheduled",
  "interview.no_show": "Candidate did not show up",
  "offer.created": "Offer created",
  "offer.sent": "Offer sent",
  "offer.accepted": "Offer accepted",
  "offer.declined": "Offer declined",
  "offer.withdrawn": "Offer withdrawn",
  "offer.expired": "Offer expired",
  "scorecard.submitted": "Scorecard submitted",
  "task.created": "Task created",
  "task.updated": "Task updated",
  "task.completed": "Task completed",
  "task.deleted": "Task deleted",
  "document.signature_sent": "Document sent for signature",
  "document.signature_changed": "Document signature status changed",
  "document.signature_voided": "Document signature voided",
  "job.published": "Job published",
  "job.updated": "Job updated",
  "job.closed": "Job closed",
  "evaluation.completed": "AI evaluation completed",
  "webhook.received": "Inbound webhook received",
};

export const WEBHOOK_EVENT_LABELS = {
  ...ESTABLISHED_LABELS,
  ...Object.fromEntries(liveAddedEvents.map(([name, event]) => [name, event.label])),
} as Record<WebhookEvent, string>;

/** English title of an event; automations also post for events webhooks never get. */
export function eventTitle(event: string): string {
  const known = (WEBHOOK_EVENT_LABELS as Record<string, string>)[event];
  if (known) return known;
  const words = event.replace(/[._]/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * camelCase key under `labels.webhooks.events` for an event id, so UI can show
 * a translated label. WEBHOOK_EVENT_LABELS stays English for stored data and
 * outbound messages.
 */
export function webhookEventLabelKey(event: WebhookEvent): string {
  return event.replace(/[._]([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}

export function isWebhookEvent(value: string): value is WebhookEvent {
  return (WEBHOOK_EVENTS as readonly string[]).includes(value);
}

/** Backoff schedule (ms) indexed by attempt number. Length = max attempts. */
export const RETRY_BACKOFF_MS = [
  60_000, // 1 min
  5 * 60_000, // 5 min
  30 * 60_000, // 30 min
  2 * 60 * 60_000, // 2 h
  6 * 60 * 60_000, // 6 h
  24 * 60 * 60_000, // 24 h
] as const;

export const MAX_WEBHOOK_ATTEMPTS = RETRY_BACKOFF_MS.length;

export type WebhookEnvelopeInput = {
  event: WebhookEvent;
  workspaceId: string;
  data: Record<string, unknown>;
  eventId?: string;
  eventVersion?: number;
  schemaVersion?: number;
  occurredAt?: string;
  parentRunId?: string;
  aggregateType?: string;
  aggregateId?: string;
};

/**
 * Stable, versioned delivery contract. The original fields are intentionally
 * retained for existing consumers; new consumers should use eventId and the
 * explicit metadata fields for deduplication and replay-safe processing.
 */
export function buildWebhookEnvelope(input: WebhookEnvelopeInput): Record<string, unknown> {
  const occurredAt = input.occurredAt ?? new Date().toISOString();
  // Ours, to tell a person's act from an automation's: not part of the event.
  const data = { ...input.data };
  delete data.causedByPerson;
  return {
    event: input.event,
    eventId: input.eventId ?? null,
    eventVersion: input.eventVersion ?? 1,
    schemaVersion: input.schemaVersion ?? 1,
    occurredAt,
    created: Math.floor(Date.parse(occurredAt) / 1000),
    workspace: input.workspaceId,
    workspaceId: input.workspaceId,
    parentRunId: input.parentRunId ?? null,
    aggregate: input.aggregateType || input.aggregateId
      ? { type: input.aggregateType ?? null, id: input.aggregateId ?? null }
      : null,
    data,
  };
}
