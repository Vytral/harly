/** Types of the communications log, safe to import from client code. */

export type CommunicationState =
  | "queued"
  | "scheduled"
  | "held"
  | "sent"
  | "bounced"
  | "complained"
  | "failed"
  | "cancelled"
  | "not_sent";

export const COMMUNICATION_REASONS = [
  // Stage email rules (features/comms/policy.ts).
  "policy_never",
  "stage_off",
  "not_forward",
  "offer_not_sent",
  "needs_choice",
  "caller_skipped",
  "not_applicable",
  "no_address",
  "suppressed",
  // Bulk email and delivery.
  "consent_ended",
  "missing_value",
  "unreachable",
  "rejection_pending",
  "sample",
  "superseded",
  "unknown_outcome",
  "delivery_failed",
] as const;
export type CommunicationReason = (typeof COMMUNICATION_REASONS)[number];

export type CommunicationSender = {
  type: "user" | "automation" | "api" | "mcp" | "assistant" | "mailbox" | "system";
  name: string | null;
};

export type CommunicationLink = { type: "thread" | "application" | "interview" | "offer"; id: string };

export type Communication = {
  id: string;
  /** An email kind (`pipeline.stage`, …), `message`, `stage.email` or `portal.notice`. */
  kind: string;
  channel: "email" | "portal";
  state: CommunicationState;
  reason: CommunicationReason | null;
  /** When it was recorded, with microseconds. The list is ordered by this. */
  at: string;
  scheduledFor: string | null;
  sentAt: string | null;
  sender: CommunicationSender | null;
  /** The language it was written in, when the send recorded it. */
  locale: string | null;
  applicationId: string | null;
  jobTitle: string | null;
  /** Null when there is none, or when this person may not open where it lives. */
  subject: string | null;
  /** The stage an email or decision is about. */
  stageName: string | null;
  /** A portal notice, to be worded in the reader's language. */
  notice: { type: string; title: string; params: unknown } | null;
  link: CommunicationLink | null;
  /** The reader may still stop it: a stage update that has not left. */
  cancellable: boolean;
  /** Who stopped it, and when; null when nobody did or it was not recorded. */
  cancelled: { by: string | null; at: string } | null;
};

/** The message key of a kind: catalog keys cannot hold dots. */
export const communicationKindKey = (kind: string) => kind.replaceAll(".", "_");
