/**
 * Everything the booking page may know. It is all a candidate learns: no busy
 * time, no reason a time is missing, nobody who could be chosen. Client-safe.
 */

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
  | { state: "open"; header: PublicHeader; slots: string[] }
  | {
      state: "booked";
      header: PublicHeader;
      interviewId: string;
      startsAt: string;
      /** The zone they booked in. */
      timeZone: string | null;
      location: string | null;
    };

export type BookResult =
  | { status: "booked" }
  /** With the times as they are now. */
  | { status: "taken"; slots: string[] }
  | { status: "closed" }
  | { status: "expired" }
  | { status: "rate_limited" }
  | { status: "error" };

export type NoteResult = { status: "sent" | "closed" | "rate_limited" | "error" };
