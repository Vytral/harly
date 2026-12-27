/**
 * Everything the booking page may know. It is all a candidate learns: no busy
 * time, no reason a time is missing, nobody who could be chosen. Client-safe.
 */

import type { ChangeRefusal } from "./change-policy";

export const MAX_NOTE_LENGTH_PUBLIC = 1000;

export type PublicHeader = {
  companyName: string;
  logoUrl: string | null;
  jobTitle: string;
  /** Null: show the translated interview type. */
  interviewName: string | null;
  type: "screening" | "culture_fit" | "technical" | "onsite" | "final";
  mode: "video" | "phone" | "onsite";
  durationMins: number;
  /** Empty unless the rules allow names. */
  interviewers: string[];
  message: string | null;
};

export type PublicInvitation =
  /** One answer for revoked, closed, unknown and tampered links. */
  | { state: "closed" }
  | { state: "rate_limited" }
  | { state: "expired"; header: PublicHeader }
  /** `cancelled`: they cancelled a booking and may choose again. */
  | { state: "open"; header: PublicHeader; slots: string[]; cancelled?: true }
  /** They cancelled and may not choose again here. */
  | { state: "cancelled"; header: PublicHeader; startsAt: string; timeZone: string | null }
  | {
      state: "booked";
      header: PublicHeader;
      interviewId: string;
      startsAt: string;
      /** The zone they booked in. */
      timeZone: string | null;
      location: string | null;
      /** ISO; orders the calendar file after the ones already sent. */
      updatedAt: string;
      change: PublicChange;
    };

export type BookResult =
  | { status: "booked" }
  /** With the times as they are now. */
  | { status: "taken"; slots: string[] }
  /** Booked meanwhile, at another time. */
  | { status: "changed" }
  | { status: "closed" }
  | { status: "expired" }
  | { status: "rate_limited" }
  | { status: "error" };

export type PublicChange = {
  reschedule: "ok" | ChangeRefusal;
  cancel: "ok" | Exclude<ChangeRefusal, "limit">;
  /** ISO; changes are possible until then. */
  changeBy: string;
  movesLeft: number;
  /** After cancelling they can book again on this link. */
  rebookAfterCancel: boolean;
  /** Times it can move to; empty unless `reschedule` is "ok". */
  slots: string[];
};

/** What the candidate was looking at when they pressed a button. */
export type SeenBooking = { interviewId: string; startsAt: string };

export type RescheduleResult =
  | { status: "moved" }
  | { status: "taken"; slots: string[] }
  | { status: "changed" | "closed" | "rate_limited" | "error" | ChangeRefusal };

export type CancelResult = {
  status: "cancelled" | "changed" | "closed" | "not_allowed" | "too_late" | "rate_limited" | "error";
};

export type NoteResult = { status: "sent" | "closed" | "rate_limited" | "error" };

/** The buttons of one invitation, behind whichever door the candidate came through. */
export type BookingActions = {
  book: (input: { startsAt: string; timeZone: string }) => Promise<BookResult>;
  note: (note: string) => Promise<NoteResult>;
  reschedule: (input: SeenBooking & { to: string; timeZone: string; reason: string }) => Promise<RescheduleResult>;
  cancel: (input: SeenBooking & { reason: string }) => Promise<CancelResult>;
};
