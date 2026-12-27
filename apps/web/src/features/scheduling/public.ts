import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { db, interviewInvitations, user, workspaceSettings } from "@harly/db";

import { loadInterviewPeople } from "@/features/interviews/participants";
import { isValidTimeZone, normalizeTimeZone } from "@/features/reports/window";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { createLogger } from "@/lib/logger";
import { currentOriginHash, passesPortalRateLimit } from "@/lib/portal-rate-limit";
import { persistDomainEvent, publishPersistedDomainEvents } from "@/server/events/emit";

import { bookInvitation } from "./booking";
import {
  candidateInvitationState,
  loadInvitationContext,
  type InvitationContext,
} from "./candidate-state";
import { isOffered, slotInputFor } from "./listing";
import { notifyTimesNeeded } from "./notices";
import { invitationEventPayload } from "./events";
import {
  MAX_NOTE_LENGTH_PUBLIC,
  type BookResult,
  type NoteResult,
  type PublicHeader,
  type PublicInvitation,
} from "./public-shared";
import { bookingRulesSchema, type BookingRules } from "./rules";
import { candidateSlots, computeSlots } from "./slots";
import { parseInvitationToken, signatureMatches } from "./token";

/**
 * The booking page's server side. The signed link is the only authority here,
 * and reading never changes anything, so a mail scanner that follows it cannot
 * book.
 */

const log = createLogger("interview-booking");

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** One message to the team per quiet period, however often it is pressed. */
const NOTE_QUIET_MS = 10 * MINUTE_MS;

async function withinReadLimit(invitationId: string | null): Promise<boolean> {
  const tiers = [
    { limit: 60, windowMs: MINUTE_MS },
    { limit: 600, windowMs: 24 * HOUR_MS },
  ];
  const origin = await passesPortalRateLimit(`schedule-read:${await currentOriginHash()}`, tiers);
  if (!origin || !invitationId) return origin;
  return passesPortalRateLimit(`schedule-read:${invitationId}`, tiers);
}

async function withinWriteLimit(invitationId: string | null): Promise<boolean> {
  const origin = await passesPortalRateLimit(`schedule-write:${await currentOriginHash()}`, [
    { limit: 30, windowMs: HOUR_MS },
  ]);
  if (!origin || !invitationId) return origin;
  return passesPortalRateLimit(`schedule-write:${invitationId}`, [{ limit: 10, windowMs: HOUR_MS }]);
}

/** The invitation the link was signed for, or null. */
async function verify(token: string): Promise<InvitationContext | null> {
  const parsed = parseInvitationToken(token);
  if (!parsed) return null;
  const context = await loadInvitationContext(parsed.invitationId);
  // Signing also for an unknown id keeps the two refusals alike.
  const matches = signatureMatches(parsed.signature, parsed.invitationId, context?.invitation.tokenVersion ?? 0);
  return matches ? context : null;
}

async function namesOf(userIds: string[]): Promise<string[]> {
  if (userIds.length === 0) return [];
  const rows = await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, userIds));
  const byId = new Map(rows.map((row) => [row.id, row.name]));
  return userIds.flatMap((id) => byId.get(id) ?? []);
}

async function headerOf(context: InvitationContext, rules: BookingRules): Promise<PublicHeader> {
  const booked = context.invitation.status === "booked" ? context.interview : null;
  let interviewers: string[] = [];
  if (rules.showInterviewerNames) {
    // Before booking only those who attend whatever the time; who a "one of"
    // group gets is revealed with the booking.
    const panel = new Set(rules.groups.flatMap((group) => group.userIds));
    const ids = booked
      ? await attendeesOf(booked.workspaceId, booked.id, panel)
      : [...new Set(rules.groups.flatMap((group) => (group.mode === "all" ? group.userIds : [])))];
    interviewers = await namesOf(ids);
  }
  const branding = await getWorkspaceEmailBranding(context.invitation.workspaceId);
  return {
    companyName: context.companyName,
    logoUrl: branding.logoUrl ?? null,
    jobTitle: context.job.title,
    interviewName: rules.publicName,
    type: booked?.type ?? rules.type,
    mode: booked?.mode ?? rules.mode,
    durationMins: booked?.durationMins ?? rules.durationMins,
    interviewers,
    message: booked ? booked.candidateMessage : rules.candidateMessage,
  };
}

async function attendeesOf(workspaceId: string, interviewId: string, panel: Set<string>): Promise<string[]> {
  const people = await loadInterviewPeople({ workspaceId, interviewId });
  return people.filter((person) => panel.has(person.userId)).map((person) => person.userId);
}

/** The times this invitation can be booked at right now, and nothing about them. */
async function openSlots(context: InvitationContext, rules: BookingRules, now: Date): Promise<string[]> {
  const { invitation } = context;
  const { input } = await slotInputFor({
    workspaceId: invitation.workspaceId,
    candidateId: invitation.candidateId,
    rules,
    now,
    invitationId: invitation.id,
  });
  return candidateSlots(computeSlots(input))
    .filter((slot) => isOffered(invitation.offeredSlots, slot.startsAt))
    .map((slot) => slot.startsAt.toISOString());
}

function rulesOf(context: InvitationContext): BookingRules | null {
  const parsed = bookingRulesSchema.safeParse(context.invitation.rules);
  if (!parsed.success) log.error({ invitationId: context.invitation.id }, "invitation has unreadable rules");
  return parsed.success ? parsed.data : null;
}

export async function loadPublicInvitation(
  token: string,
  options: { now?: Date } = {},
): Promise<PublicInvitation> {
  const now = options.now ?? new Date();
  if (!(await withinReadLimit(parseInvitationToken(token)?.invitationId ?? null))) {
    return { state: "rate_limited" };
  }
  const context = await verify(token);
  const rules = context && rulesOf(context);
  if (!context || !rules) return { state: "closed" };
  const state = candidateInvitationState(context, now);
  if (state === "closed") return { state };
  const header = await headerOf(context, rules);
  if (state === "expired") return { state, header };
  if (state === "open") return { state, header, slots: await openSlots(context, rules, now) };
  const interview = context.interview!;
  return {
    state,
    header,
    interviewId: interview.id,
    startsAt: interview.scheduledAt.toISOString(),
    timeZone: context.invitation.candidateTimeZone,
    location: interview.meetLink ?? interview.location,
  };
}

export async function bookSlot(
  token: string,
  input: { startsAt: string; timeZone: string },
  options: { now?: Date } = {},
): Promise<BookResult> {
  const now = options.now ?? new Date();
  try {
    if (!(await withinWriteLimit(parseInvitationToken(token)?.invitationId ?? null))) {
      return { status: "rate_limited" };
    }
    const context = await verify(token);
    if (!context) return { status: "closed" };
    const startsAt = new Date(input.startsAt);
    const [settings] = await db
      .select({ timeZone: workspaceSettings.timezone })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, context.invitation.workspaceId));
    const outcome = await bookInvitation({
      invitationId: context.invitation.id,
      tokenVersion: context.invitation.tokenVersion,
      startsAt: Number.isNaN(startsAt.getTime()) ? new Date(0) : startsAt,
      timeZone: isValidTimeZone(input.timeZone) ? input.timeZone : normalizeTimeZone(settings?.timeZone),
      now,
    });
    if (outcome.status === "booked") return { status: "booked" };
    if (outcome.status !== "taken") return { status: outcome.status };
    const fresh = await loadInvitationContext(context.invitation.id);
    const rules = fresh && rulesOf(fresh);
    return {
      status: "taken",
      slots: fresh && rules ? await openSlots(fresh, rules, now) : [],
    };
  } catch (error) {
    log.error(error, "booking failed");
    return { status: "error" };
  }
}

/**
 * "No time suits me", or on an expired link "send me a new one". The answer is
 * the same whether or not the team is told this time.
 */
export async function sendNoTimesNote(
  token: string,
  note: string,
  options: { now?: Date } = {},
): Promise<NoteResult> {
  const now = options.now ?? new Date();
  try {
    if (!(await withinWriteLimit(parseInvitationToken(token)?.invitationId ?? null))) {
      return { status: "rate_limited" };
    }
    const context = await verify(token);
    if (!context) return { status: "closed" };
    const state = candidateInvitationState(context, now);
    if (state !== "open" && state !== "expired") return { status: "closed" };
    const { id, workspaceId } = context.invitation;
    const text = note.trim().slice(0, MAX_NOTE_LENGTH_PUBLIC) || null;

    const told = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(interviewInvitations)
        .where(and(eq(interviewInvitations.workspaceId, workspaceId), eq(interviewInvitations.id, id)))
        .for("update");
      if (!row || row.tokenVersion !== context.invitation.tokenVersion) return null;
      const notify = !row.noteAt || now.getTime() - row.noteAt.getTime() >= NOTE_QUIET_MS;
      await tx
        .update(interviewInvitations)
        .set({ candidateNote: text ?? row.candidateNote, noteAt: notify ? now : row.noteAt, updatedAt: now })
        .where(eq(interviewInvitations.id, id));
      if (!notify) return null;
      return persistDomainEvent(tx, {
        name: "interview_invitation.times_needed",
        workspaceId,
        aggregateType: "interview_invitation",
        aggregateId: id,
        payload: { ...invitationEventPayload(row), reason: "candidate_note" },
      });
    });
    if (told) {
      await publishPersistedDomainEvents([told]);
      await notifyTimesNeeded({
        workspaceId,
        invitationId: id,
        applicationId: context.invitation.applicationId,
        candidateId: context.invitation.candidateId,
        candidateName: `${context.candidate.firstName} ${context.candidate.lastName}`.trim(),
        jobTitle: context.job.title,
        createdById: context.invitation.createdById,
        noteAt: now,
      });
    }
    return { status: "sent" };
  } catch (error) {
    log.error(error, "note could not be saved");
    return { status: "error" };
  }
}
