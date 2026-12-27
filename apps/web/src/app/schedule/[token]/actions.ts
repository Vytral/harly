"use server";

import { askForChange, bookSlot, cancelSlot, rescheduleSlot, sendNoTimesNote } from "@/features/scheduling/public";
import type {
  BookResult,
  CancelResult,
  NoteResult,
  RescheduleResult,
  SeenBooking,
} from "@/features/scheduling/public-shared";

/** The signed token is the authority; the service checks it, the limits and the state. */

export async function bookSlotAction(
  token: string,
  input: { startsAt: string; timeZone: string },
): Promise<BookResult> {
  return bookSlot(String(token), {
    startsAt: String(input?.startsAt),
    timeZone: String(input?.timeZone),
  });
}

export async function sendNoTimesNoteAction(token: string, note: string): Promise<NoteResult> {
  return sendNoTimesNote(String(token), String(note ?? ""));
}

const seenOf = (input: SeenBooking) => ({
  interviewId: String(input?.interviewId),
  startsAt: String(input?.startsAt),
});

export async function rescheduleSlotAction(
  token: string,
  input: SeenBooking & { to: string; timeZone: string; reason: string },
): Promise<RescheduleResult> {
  return rescheduleSlot(String(token), {
    ...seenOf(input),
    to: String(input?.to),
    timeZone: String(input?.timeZone),
    reason: String(input?.reason ?? ""),
  });
}

export async function cancelSlotAction(
  token: string,
  input: SeenBooking & { reason: string },
): Promise<CancelResult> {
  return cancelSlot(String(token), { ...seenOf(input), reason: String(input?.reason ?? "") });
}

export async function askForChangeAction(
  token: string,
  input: SeenBooking & { note: string },
): Promise<NoteResult> {
  return askForChange(String(token), { ...seenOf(input), note: String(input?.note ?? "") });
}
