/**
 * Every notification type Harly writes, or is planned to write, grouped into the
 * kinds a person can set preferences for. `kinds.test.ts` walks the codebase and
 * fails for a `notifications.type` that is not listed here.
 */

export const NOTIFICATION_CATEGORIES = [
  "mentions",
  "assigned",
  "new_applications",
  "stage_outcome",
  "interviews",
  "feedback",
  "candidate_replies",
  "approvals",
  "documents_offers",
  "delivery_privacy",
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export type EmailMode = "now" | "batch" | "digest" | "off";

/**
 * Who hears about an event of this kind when the caller names nobody:
 * `job` is the application owner and the job's hiring team, `admins` the owners
 * and admins, `explicit` only the people the caller names.
 */
type Audience = "job" | "admins" | "explicit";

export type NotificationKind = {
  category: NotificationCategory;
  /** Values of `notifications.type`. */
  types: readonly string[];
  /** Types a later 0.7 package writes; nothing writes them yet. */
  planned: readonly string[];
  audience: Audience;
  /** With `job`: owners and admins also get the in-app notice. */
  admins: boolean;
  emailModes: readonly EmailMode[];
  /** With no member preference: what 0.6.4 did. */
  defaultEmail: EmailMode;
  inAppLocked: boolean;
  emailLocked: boolean;
  quietHoursExempt: boolean;
};

const OPTIONAL: readonly EmailMode[] = ["now", "digest", "off"];
const BATCHED: readonly EmailMode[] = ["now", "batch", "digest", "off"];

function kind(
  input: Pick<NotificationKind, "category" | "audience"> & Partial<NotificationKind>,
): NotificationKind {
  return {
    types: [],
    planned: [],
    admins: false,
    emailModes: OPTIONAL,
    defaultEmail: "off",
    inAppLocked: false,
    emailLocked: false,
    quietHoursExempt: false,
    ...input,
  };
}

export const NOTIFICATION_KINDS = {
  mention: kind({ category: "mentions", audience: "explicit", types: ["note.mentioned"] }),
  assignment: kind({
    category: "assigned",
    audience: "explicit",
    types: ["application.assigned", "task.assigned", "task.due", "job.team_added"],
  }),
  "application.new": kind({
    category: "new_applications",
    audience: "job",
    admins: true,
    types: ["application.created"],
    emailModes: BATCHED,
    defaultEmail: "now",
  }),
  "application.progress": kind({
    category: "stage_outcome",
    audience: "job",
    admins: true,
    emailModes: BATCHED,
    types: [
      "application.stage_changed",
      "application.status_changed",
      "application.hired",
      "application.withdrawn",
      "application.rejected",
      "application.owner_changed",
      "candidate.tag_added",
      "candidate.tag_removed",
      "candidate.created",
      "candidate.updated",
      "candidate.referred",
      "candidate.referral_deleted",
      "candidate.duplicate_detected",
      "scorecard.submitted",
      "task.created",
      "task.updated",
      "task.completed",
      "task.deleted",
      "job.published",
      "job.updated",
      "job.closed",
      "evaluation.completed",
      "evaluation.reviewed",
      "evaluation_run.completed",
      "webhook.received",
      "criteria.published",
      "feedback_all_submitted",
    ],
    planned: ["candidate.merged", "candidate.talent_consent_changed"],
  }),
  "interview.invite": kind({
    category: "interviews",
    audience: "explicit",
    types: ["interview.booked", "interview.candidate_moved", "interview.candidate_canceled"],
    // The webhook event of a booking; the team hears of it as `interview.booked`.
    planned: ["interview_invitation.booked"],
    emailModes: ["now"],
    defaultEmail: "now",
    emailLocked: true,
  }),
  "interview.reminder": kind({
    category: "interviews",
    audience: "explicit",
    emailModes: ["now", "off"],
    defaultEmail: "now",
  }),
  "interview.update": kind({
    category: "interviews",
    audience: "job",
    admins: true,
    types: [
      "interview.scheduled",
      "interview.rescheduled",
      "interview.canceled",
      "interview.completed",
      "interview.no_show",
      "interview.reschedule_requested",
      "interview.invitation_expired",
      "interview.effects_failed",
      "interview.calendar_unreadable",
      "interview.interviewer_unavailable",
    ],
    planned: ["interview_invitation.created", "interview_invitation.expired"],
  }),
  /** The candidate is waiting for other times: emailed unless turned off. */
  "interview.times_needed": kind({
    category: "interviews",
    audience: "job",
    admins: true,
    types: ["interview.times_needed"],
    planned: ["interview_invitation.times_needed"],
    defaultEmail: "now",
  }),
  "feedback.due": kind({
    category: "feedback",
    audience: "explicit",
    types: [
      "feedback.requested",
      "feedback.requested_many",
      "feedback.reminder",
      "interview.feedback_due",
    ],
    defaultEmail: "now",
  }),
  "candidate.reply": kind({
    category: "candidate_replies",
    audience: "job",
    types: [
      "email.received",
      "candidate.message",
      "candidate.response_overdue",
      "candidate.withdrew",
      "candidate.resume_updated",
      "candidate.request",
    ],
    planned: ["candidate.message_received", "candidate.request_created", "candidate.request_decided", 
      "candidate_review_requested",
    ],
  }),
  approval: kind({
    category: "approvals",
    audience: "explicit",
    types: [
      "job.approval_requested",
      "job.approval_approved",
      "job.approval_rejected",
      "job.approval_cancelled",
      "offer.approval_requested",
      "offer.approval_approved",
      "offer.approval_rejected",
      "automation.approval_requested",
      "automation.approval_expiring",
    ],
    planned: ["job.approval_decided", "offer.approval_decided"],
  }),
  documents_offers: kind({
    category: "documents_offers",
    audience: "job",
    types: [
      "offer.created",
      "offer.sent",
      "offer.accepted",
      "offer.declined",
      "offer.withdrawn",
      "offer.expired",
      "offer.expiring",
      "offer.signature_not_applied",
      "document.submitted",
      "document.request_overdue",
      "document.expired",
      "document.signature_declined",
      "document.signature_sent",
      "document.signature_changed",
      "document.signature_voided",
    ],
    planned: ["document_request.completed"],
  }),
  system: kind({
    category: "delivery_privacy",
    audience: "admins",
    types: [
      "email.failed",
      "email.bounced",
      "email.complained",
      "privacy.request",
      "report.schedule_failing",
      "ai_budget_threshold",
      "integration.needs_reconnect",
      "webhook.paused",
      "automation.failing",
    ],
    inAppLocked: true,
    planned: ["automation.paused", "automation.run_failed", "email.delivery_failed", "integration.state_changed"],
  }),
  /** The result of something one person started. */
  operations: kind({
    category: "delivery_privacy",
    audience: "explicit",
    planned: ["import.completed", "import.undone"],
    types: [
      "bulk.completed",
      "bulk.stopped",
      "import.finished",
      "import.ready_to_review",
      "automation.needs_reconciliation",
      "evaluation_run_finished",
    ],
  }),
  /** "Notify the team" steps: a notice to the people the workflow names. */
  "automation.team_notice": kind({
    category: "mentions",
    audience: "explicit",
    types: ["automation.team_notice"],
  }),
  "automation.alert": kind({
    category: "mentions",
    audience: "explicit",
    types: ["workflow.alert"],
    planned: ["automation.alert"],
  }),
} satisfies Record<string, NotificationKind>;

export type NotificationKindKey = keyof typeof NOTIFICATION_KINDS;

/** Types whose email is queued by their own caller, with their own content. */
export const OWN_EMAIL_TYPES: ReadonlySet<string> = new Set([
  "application.created",
  "interview.feedback_due",
  "interview.times_needed",
]);

/** Interviewers already get these at once, with the calendar file. */
export const CALENDAR_EMAIL_TYPES: ReadonlySet<string> = new Set([
  "interview.scheduled",
  "interview.rescheduled",
  "interview.canceled",
]);

/** The kind a stored or planned `notifications.type` belongs to. */
export function kindForType(type: string): NotificationKindKey | null {
  for (const [key, value] of Object.entries(NOTIFICATION_KINDS)) {
    if (value.types.includes(type) || value.planned.includes(type)) {
      return key as NotificationKindKey;
    }
  }
  return null;
}
