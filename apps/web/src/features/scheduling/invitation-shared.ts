/** What the team sees of invitations. Client-safe. */

import type { BookingRules } from "./rules";
import type { AvailabilityExplanation, CalendarUse } from "./slots";

export type InvitationStaffState =
  | "waiting"
  /** The candidate wrote that no time suits, or asked for a new link. */
  | "times_requested"
  | "booked"
  | "expired"
  | "revoked"
  /** The candidate cancelled and may not book again on this link. */
  | "canceled"
  /** A rejection is pending: the link still works for the candidate. */
  | "on_hold"
  /** Still open, but the application or job no longer takes bookings. */
  | "closed";

export type InvitationView = {
  id: string;
  applicationId: string;
  candidateId: string;
  candidateName: string;
  jobTitle: string;
  templateId: string | null;
  state: InvitationStaffState;
  rules: BookingRules;
  sentAt: string;
  expiresAt: string;
  /** Times the candidate moved or cancelled. */
  rescheduleCount: number;
  /** Booked time. */
  startsAt: string | null;
  note: string | null;
  /** Null once the link no longer does anything. Never store or log it. */
  bookingUrl: string | null;
};

export type SlotPreview = {
  count: number;
  /** The first times, ISO, for the recruiter to check. */
  slots: string[];
  reason: AvailabilityExplanation["reason"];
  people: {
    userId: string;
    name: string;
    reason: AvailabilityExplanation["people"][number]["reason"];
    calendar: CalendarUse | null;
    usingDefaultHours: boolean;
  }[];
};

export type SchedulingErrorCode =
  | "forbidden"
  | "not_found"
  | "invalid"
  | "invalid_people"
  | "application_closed"
  | "not_open"
  | "already_open";

export type SchedulingResult<T> = { ok: true; data: T } | { ok: false; error: SchedulingErrorCode };
