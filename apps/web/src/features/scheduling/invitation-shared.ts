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
  /** The team scheduled the interview themselves. */
  | "booked_by_team"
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
  /** "Only offer specific times": the ISO starts, or null for every free one. */
  offeredSlots: string[] | null;
  /** The offered times are reserved in the panel's calendars. */
  holdsTimes: boolean;
  /** People of the invitation who can no longer attend (left or suspended). */
  unavailablePeople: string[];
  /** The application changed stage after the invitation was sent. */
  movedSinceInvited: boolean;
  /** The job is closed, so the link takes no booking. */
  jobClosed: boolean;
  /** Null once the link no longer does anything. Never store or log it. */
  bookingUrl: string | null;
};

export type SlotPreview = {
  count: number;
  /** The first times, ISO; every time of the window when asked for all. */
  slots: string[];
  /** Null when the candidate's time zone is not known. */
  candidateTimeZone: string | null;
  reason: AvailabilityExplanation["reason"];
  people: {
    userId: string;
    name: string;
    timeZone: string | null;
    reason: AvailabilityExplanation["people"][number]["reason"];
    calendar: CalendarUse | null;
    /** They do not let the workspace read their calendar. */
    notShared: boolean;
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
  | "already_open"
  /** An offered time to be held is no longer free for the panel. */
  | "slot_taken"
  /** The interview type is the default on jobs outside the member's scope. */
  | "type_in_use";

export type SchedulingResult<T> = { ok: true; data: T } | { ok: false; error: SchedulingErrorCode };
