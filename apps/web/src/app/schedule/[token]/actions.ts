"use server";

import { bookSlot, sendNoTimesNote } from "@/features/scheduling/public";
import type { BookResult, NoteResult } from "@/features/scheduling/public-shared";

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
