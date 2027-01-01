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
import { changePolicy, movedRules } from "./change-policy";
import { cancelBooking, moveBooking, reopensAfterCancel, requestChange } from "./changes";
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
  type CancelResult,
  type NoteResult,
  type PublicChange,
  type PublicHeader,
  type PublicInvitation,
  type RescheduleResult,
  type SeenBooking,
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

export async function withinReadLimit(invitationId: string | null): Promise<boolean> {
  const tiers = [
    { limit: 60, windowMs: MINUTE_MS },
    { limit: 600, windowMs: 24 * HOUR_MS },
  ];
  const origin = await passesPortalRateLimit(`schedule-read:${await currentOriginHash()}`, tiers);
  if (!origin || !invitationId) return origin;
  return passesPortalRateLimit(`schedule-read:${invitationId}`, tiers);
}

export async function withinWriteLimit(invitationId: string | null): Promise<boolean> {
  const origin = await passesPortalRateLimit(`schedule-write:${await currentOriginHash()}`, [
    { limit: 30, windowMs: HOUR_MS },
  ]);
  if (!origin || !invitationId) return origin;
  return passesPortalRateLimit(`schedule-write:${invitationId}`, [{ limit: 10, windowMs: HOUR_MS }]);
}

/**
 * The invitation whose limit a request counts against: only the one its link
 * was signed for. An id is no secret (webhooks carry it), so a request without
 * a good signature counts against the caller's address alone.
 */
const limitedAs = async (token: string) => (await verify(token))?.invitation.id ?? null;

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
  // Also for a cancelled one that cannot be booked again: it describes what was.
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

/** The times a booked interview can move to: its own length, the people on it, not its own time. */
async function moveSlots(context: InvitationContext, rules: BookingRules, now: Date): Promise<string[]> {
  const { invitation } = context;
  const interview = context.interview!;
  const people = await loadInterviewPeople({ workspaceId: invitation.workspaceId, interviewId: interview.id });
  const within = movedRules(rules, interview, {
    interviewerIds: people.filter((person) => person.role !== "observer").map((person) => person.userId),
    observerIds: people.filter((person) => person.role === "observer").map((person) => person.userId),
  });
  const { input } = await slotInputFor({
    workspaceId: invitation.workspaceId,
    candidateId: invitation.candidateId,
    rules: within,
    now,
    invitationId: invitation.id,
    excludeInterviewId: interview.id,
  });
  return candidateSlots(computeSlots(input))
    .filter((slot) => isOffered(invitation.offeredSlots, slot.startsAt))
    .filter((slot) => slot.startsAt.getTime() !== interview.scheduledAt.getTime())
    .map((slot) => slot.startsAt.toISOString());
}

async function changeOf(context: InvitationContext, rules: BookingRules, now: Date): Promise<PublicChange> {
  const policy = changePolicy(rules, context.invitation.rescheduleCount, context.interview!.scheduledAt, now);
  return {
    reschedule: policy.reschedule,
    cancel: policy.cancel,
    changeBy: policy.changeBy.toISOString(),
    movesLeft: policy.movesLeft,
    rebookAfterCancel: reopensAfterCancel(rules, context),
    slots: policy.reschedule === "ok" ? await moveSlots(context, rules, now) : [],
  };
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
  if (!(await withinReadLimit(await limitedAs(token)))) {
    return { state: "rate_limited" };
  }
  const context = await verify(token);
  return context ? invitationView(context, now) : { state: "closed" };
}

/** What a candidate sees of an invitation. The caller has checked whose it is. */
export async function invitationView(context: InvitationContext, now: Date): Promise<PublicInvitation> {
  const rules = rulesOf(context);
  if (!rules) return { state: "closed" };
  const state = candidateInvitationState(context, now);
  if (state === "closed") return { state };
  const header = await headerOf(context, rules);
  if (state === "expired") return { state, header };
  if (state === "open") {
    const cancelled = context.interview?.status === "canceled" ? { cancelled: true as const } : {};
    return { state, header, slots: await openSlots(context, rules, now), ...cancelled };
  }
  const interview = context.interview!;
  if (state === "cancelled") {
    return {
      state,
      header,
      startsAt: interview.scheduledAt.toISOString(),
      timeZone: context.invitation.candidateTimeZone,
    };
  }
  return {
    state,
    header,
    interviewId: interview.id,
    startsAt: interview.scheduledAt.toISOString(),
    timeZone: context.invitation.candidateTimeZone,
    location: interview.meetLink ?? interview.location,
    updatedAt: interview.updatedAt.toISOString(),
    change: await changeOf(context, rules, now),
  };
}

/** The zone the candidate picked in, or the workspace's when it is not one. */
async function zoneOf(context: InvitationContext, timeZone: string): Promise<string> {
  if (isValidTimeZone(timeZone)) return timeZone;
  const [settings] = await db
    .select({ timeZone: workspaceSettings.timezone })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, context.invitation.workspaceId));
  return normalizeTimeZone(settings?.timeZone);
}

/** The write limit and the link, for the actions on a booked interview. */
async function seenBooking(token: string) {
  if (!(await withinWriteLimit(await limitedAs(token)))) return "rate_limited" as const;
  return (await verify(token)) ?? ("closed" as const);
}

/** The booking the candidate was looking at, or null when it is not this one. */
function seenRequest(context: InvitationContext, seen: SeenBooking) {
  const from = new Date(seen.startsAt);
  if (Number.isNaN(from.getTime()) || context.interview?.id !== seen.interviewId) return null;
  return {
    invitationId: context.invitation.id,
    tokenVersion: context.invitation.tokenVersion,
    interviewId: seen.interviewId,
    from,
  };
}

const textOf = (note: string) => note.trim().slice(0, MAX_NOTE_LENGTH_PUBLIC) || null;

type MoveInput = SeenBooking & { to: string; timeZone: string; reason: string };

export async function rescheduleSlot(
  token: string,
  input: MoveInput,
  options: { now?: Date } = {},
): Promise<RescheduleResult> {
  try {
    const found = await seenBooking(token);
    if (typeof found === "string") return { status: found };
    return await rescheduleFor(found, input, options.now ?? new Date());
  } catch (error) {
    log.error(error, "rescheduling failed");
    return { status: "error" };
  }
}

/** Move a booked interview. The caller has checked whose it is and the write limit. */
export async function rescheduleFor(
  context: InvitationContext,
  input: MoveInput,
  now: Date,
): Promise<RescheduleResult> {
  const request = seenRequest(context, input);
  if (!request) return { status: "closed" };
  const to = new Date(input.to);
  const outcome = await moveBooking({
    ...request,
    to: Number.isNaN(to.getTime()) ? new Date(0) : to,
    timeZone: await zoneOf(context, input.timeZone),
    reason: textOf(input.reason),
    now,
  });
  if (outcome.status !== "taken") return { status: outcome.status };
  const fresh = await loadInvitationContext(context.invitation.id);
  const rules = fresh && rulesOf(fresh);
  return {
    status: "taken",
    slots: fresh?.interview && rules ? await moveSlots(fresh, rules, now) : [],
  };
}

export async function cancelSlot(
  token: string,
  input: SeenBooking & { reason: string },
  options: { now?: Date } = {},
): Promise<CancelResult> {
  try {
    const found = await seenBooking(token);
    if (typeof found === "string") return { status: found };
    return await cancelFor(found, input, options.now);
  } catch (error) {
    log.error(error, "cancelling failed");
    return { status: "error" };
  }
}

/** Cancel a booked interview. The caller has checked whose it is and the write limit. */
export async function cancelFor(
  context: InvitationContext,
  input: SeenBooking & { reason: string },
  now?: Date,
): Promise<CancelResult> {
  const request = seenRequest(context, input);
  if (!request) return { status: "closed" };
  const outcome = await cancelBooking({ ...request, reason: textOf(input.reason), now });
  return { status: outcome.status };
}

/** When the link does not let them change it: ask the team. */
export async function askForChange(
  token: string,
  input: SeenBooking & { note: string },
  options: { now?: Date } = {},
): Promise<NoteResult> {
  try {
    const found = await seenBooking(token);
    if (typeof found === "string") return { status: found };
    const request = seenRequest(found, input);
    if (!request) return { status: "closed" };
    const outcome = await requestChange({ ...request, note: textOf(input.note), now: options.now });
    // A move in the meantime leaves nothing to ask about that time.
    return { status: outcome === "sent" ? "sent" : "closed" };
  } catch (error) {
    log.error(error, "change request could not be saved");
    return { status: "error" };
  }
}

export async function bookSlot(
  token: string,
  input: { startsAt: string; timeZone: string },
  options: { now?: Date } = {},
): Promise<BookResult> {
  try {
    if (!(await withinWriteLimit(await limitedAs(token)))) {
      return { status: "rate_limited" };
    }
    const context = await verify(token);
    if (!context) return { status: "closed" };
    return await bookFor(context, input, options.now ?? new Date());
  } catch (error) {
    log.error(error, "booking failed");
    return { status: "error" };
  }
}

/** Book an offered time. The caller has checked whose it is and the write limit. */
export async function bookFor(
  context: InvitationContext,
  input: { startsAt: string; timeZone: string },
  now: Date,
): Promise<BookResult> {
  const parsed = new Date(input.startsAt);
  const startsAt = Number.isNaN(parsed.getTime()) ? new Date(0) : parsed;
  const outcome = await bookInvitation({
    invitationId: context.invitation.id,
    tokenVersion: context.invitation.tokenVersion,
    startsAt,
    timeZone: await zoneOf(context, input.timeZone),
    now,
  });
  if (outcome.status === "booked") {
    if (!outcome.repeated) return { status: "booked" };
    // Booked elsewhere at another time: say so instead of confirming this one.
    const made = (await loadInvitationContext(context.invitation.id))?.interview;
    return { status: made && made.scheduledAt.getTime() !== startsAt.getTime() ? "changed" : "booked" };
  }
  if (outcome.status !== "taken") return { status: outcome.status };
  const fresh = await loadInvitationContext(context.invitation.id);
  const rules = fresh && rulesOf(fresh);
  return {
    status: "taken",
    slots: fresh && rules ? await openSlots(fresh, rules, now) : [],
  };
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
  try {
    if (!(await withinWriteLimit(await limitedAs(token)))) {
      return { status: "rate_limited" };
    }
    const context = await verify(token);
    if (!context) return { status: "closed" };
    return await noteFor(context, note, options.now ?? new Date());
  } catch (error) {
    log.error(error, "note could not be saved");
    return { status: "error" };
  }
}

/** Tell the team no time suits. The caller has checked whose it is and the write limit. */
export async function noteFor(context: InvitationContext, note: string, now: Date): Promise<NoteResult> {
  const state = candidateInvitationState(context, now);
  if (state !== "open" && state !== "expired" && state !== "cancelled") return { status: "closed" };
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
      causedByPerson: true,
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
}
