"use server";

import { cookies } from "next/headers";

import {
  bookPortalSlot,
  cancelPortalSlot,
  loadPortalInvitation,
  reschedulePortalSlot,
  sendPortalNoTimesNote,
} from "@/features/scheduling/portal";
import type {
  BookResult,
  CancelResult,
  NoteResult,
  PublicInvitation,
  RescheduleResult,
  SeenBooking,
} from "@/features/scheduling/public-shared";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";

/**
 * The portal session is the authority; the service checks that the invitation is
 * theirs, the limits and the state. Without a session every answer is "closed".
 */

async function portalSession() {
  const token = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
  return token ? resolvePortalSession(token) : null;
}

const seenOf = (input: SeenBooking) => ({
  interviewId: String(input?.interviewId),
  startsAt: String(input?.startsAt),
});

export async function loadPortalInvitationAction(invitationId: string): Promise<PublicInvitation> {
  const session = await portalSession();
  return session ? loadPortalInvitation(session, String(invitationId)) : { state: "closed" };
}

export async function bookPortalSlotAction(
  invitationId: string,
  input: { startsAt: string; timeZone: string },
): Promise<BookResult> {
  const session = await portalSession();
  if (!session) return { status: "closed" };
  return bookPortalSlot(session, String(invitationId), {
    startsAt: String(input?.startsAt),
    timeZone: String(input?.timeZone),
  });
}

export async function sendPortalNoTimesNoteAction(invitationId: string, note: string): Promise<NoteResult> {
  const session = await portalSession();
  if (!session) return { status: "closed" };
  return sendPortalNoTimesNote(session, String(invitationId), String(note ?? ""));
}

export async function reschedulePortalSlotAction(
  invitationId: string,
  input: SeenBooking & { to: string; timeZone: string; reason: string },
): Promise<RescheduleResult> {
  const session = await portalSession();
  if (!session) return { status: "closed" };
  return reschedulePortalSlot(session, String(invitationId), {
    ...seenOf(input),
    to: String(input?.to),
    timeZone: String(input?.timeZone),
    reason: String(input?.reason ?? ""),
  });
}

export async function cancelPortalSlotAction(
  invitationId: string,
  input: SeenBooking & { reason: string },
): Promise<CancelResult> {
  const session = await portalSession();
  if (!session) return { status: "closed" };
  return cancelPortalSlot(session, String(invitationId), {
    ...seenOf(input),
    reason: String(input?.reason ?? ""),
  });
}
