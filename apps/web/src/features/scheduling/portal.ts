import "server-only";

import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { db, interviewInvitations, workspaceSettings } from "@harly/db";

import { createLogger } from "@/lib/logger";

import { candidateInvitationState, loadInvitationContext, type InvitationContext } from "./candidate-state";
import { changePolicy, type ChangePolicy } from "./change-policy";
import {
  bookFor,
  cancelFor,
  invitationView,
  noteFor,
  rescheduleFor,
  withinReadLimit,
  withinWriteLimit,
} from "./public";
import type {
  BookResult,
  CancelResult,
  NoteResult,
  PublicHeader,
  PublicInvitation,
  RescheduleResult,
  SeenBooking,
} from "./public-shared";
import { bookingRulesSchema } from "./rules";

/**
 * The same invitations inside the candidate portal. The session stands where the
 * signed link stands on the public page and nothing else differs: the same
 * candidate rule, slot engine, limits and writes.
 */

const log = createLogger("interview-booking");

export type PortalScope = { workspaceId: string; candidateId: string };

export type PortalBooking = { invitationId: string; applicationId: string } & (
  | { state: "open"; interviewName: string | null; type: PublicHeader["type"]; expiresAt: Date }
  | { state: "booked"; interviewId: string; reschedule: ChangePolicy["reschedule"]; cancel: ChangePolicy["cancel"] }
);

/**
 * What the candidate can still do by themselves on these applications: choose a
 * time, or change one they chose.
 */
export async function listPortalBookings(
  scope: PortalScope,
  applicationIds: readonly string[],
  now: Date = new Date(),
): Promise<PortalBooking[]> {
  if (applicationIds.length === 0) return [];
  const rows = await db
    .select({ id: interviewInvitations.id })
    .from(interviewInvitations)
    .where(
      and(
        eq(interviewInvitations.workspaceId, scope.workspaceId),
        eq(interviewInvitations.candidateId, scope.candidateId),
        inArray(interviewInvitations.applicationId, [...applicationIds]),
        inArray(interviewInvitations.status, ["open", "booked"]),
      ),
    )
    .orderBy(asc(interviewInvitations.createdAt), asc(interviewInvitations.id));
  const found = await Promise.all(
    rows.map(async ({ id }): Promise<PortalBooking[]> => {
      const context = await loadInvitationContext(id);
      const rules = context && bookingRulesSchema.safeParse(context.invitation.rules);
      if (!context || !rules?.success) return [];
      const state = candidateInvitationState(context, now);
      const base = { invitationId: id, applicationId: context.invitation.applicationId };
      if (state === "open") {
        const { publicName: interviewName, type } = rules.data;
        return [{ ...base, state, interviewName, type, expiresAt: context.invitation.expiresAt }];
      }
      if (state !== "booked") return [];
      const interview = context.interview!;
      const { reschedule, cancel } = changePolicy(
        rules.data,
        context.invitation.rescheduleCount,
        interview.scheduledAt,
        now,
      );
      return [{ ...base, state, interviewId: interview.id, reschedule, cancel }];
    }),
  );
  return found.flat();
}

/** The candidate's own invitation in their own workspace, or null. */
async function owned(scope: PortalScope, invitationId: string): Promise<InvitationContext | null> {
  if (!z.uuid().safeParse(invitationId).success) return null;
  const context = await loadInvitationContext(invitationId);
  if (
    !context ||
    context.invitation.workspaceId !== scope.workspaceId ||
    context.invitation.candidateId !== scope.candidateId
  ) {
    return null;
  }
  return context;
}

export async function loadPortalInvitation(
  scope: PortalScope,
  invitationId: string,
  options: { now?: Date } = {},
): Promise<PublicInvitation> {
  const context = await owned(scope, invitationId);
  // Counted only for their own, so nobody can use up another person's allowance.
  if (!(await withinReadLimit(context?.invitation.id ?? null))) return { state: "rate_limited" };
  if (!context) return { state: "closed" };
  const view = await invitationView(context, options.now ?? new Date());
  if (!("header" in view) || view.header.interviewers.length === 0) return view;
  // Inside the portal the workspace's "show the hiring team" setting applies too.
  const [settings] = await db
    .select({ show: workspaceSettings.portalShowHiringTeam })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, scope.workspaceId));
  return settings?.show === true ? view : { ...view, header: { ...view.header, interviewers: [] } };
}

/** Ownership, then the limit the link counts against too, then the work. */
async function onOwn<T extends { status: string }>(
  scope: PortalScope,
  invitationId: string,
  work: (context: InvitationContext) => Promise<T>,
): Promise<T | { status: "closed" | "rate_limited" | "error" }> {
  try {
    const context = await owned(scope, invitationId);
    if (!(await withinWriteLimit(context?.invitation.id ?? null))) return { status: "rate_limited" };
    return context ? await work(context) : { status: "closed" };
  } catch (error) {
    log.error(error, "portal booking action failed");
    return { status: "error" };
  }
}

export function bookPortalSlot(
  scope: PortalScope,
  invitationId: string,
  input: { startsAt: string; timeZone: string },
  options: { now?: Date } = {},
): Promise<BookResult> {
  return onOwn<BookResult>(scope, invitationId, (context) => bookFor(context, input, options.now ?? new Date()));
}

export function sendPortalNoTimesNote(
  scope: PortalScope,
  invitationId: string,
  note: string,
  options: { now?: Date } = {},
): Promise<NoteResult> {
  return onOwn<NoteResult>(scope, invitationId, (context) => noteFor(context, note, options.now ?? new Date()));
}

export function reschedulePortalSlot(
  scope: PortalScope,
  invitationId: string,
  input: SeenBooking & { to: string; timeZone: string; reason: string },
  options: { now?: Date } = {},
): Promise<RescheduleResult> {
  return onOwn<RescheduleResult>(scope, invitationId, (context) =>
    rescheduleFor(context, input, options.now ?? new Date()),
  );
}

export function cancelPortalSlot(
  scope: PortalScope,
  invitationId: string,
  input: SeenBooking & { reason: string },
  options: { now?: Date } = {},
): Promise<CancelResult> {
  return onOwn<CancelResult>(scope, invitationId, (context) => cancelFor(context, input, options.now));
}
