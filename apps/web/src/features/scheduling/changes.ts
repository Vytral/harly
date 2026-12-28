import "server-only";

import { and, eq, inArray, ne, sql } from "drizzle-orm";

import {
  applications,
  db,
  interviewInvitations,
  interviews,
  member,
  type Interview,
} from "@harly/db";

import { InterviewServiceError } from "@/features/interviews/errors";
import {
  closeInterview,
  updateInterview,
  type CloseGuard,
  type InterviewContext,
  type SlotGuard,
} from "@/features/interviews/lifecycle";
import { loadInterviewPeople, type InterviewPerson } from "@/features/interviews/participants";
import { askToReschedule } from "@/features/interviews/reschedule-request";
import { createLogger } from "@/lib/logger";

import { chooseAssignment, type Assignment } from "./assign";
import { refreshExternalCalendars } from "./availability";
import {
  candidateInvitationState,
  loadInvitationContext,
  type InvitationContext,
} from "./candidate-state";
import { changePolicy, movedRules, type ChangeRefusal } from "./change-policy";
import { lockApplication } from "./invitations";
import { isOffered, panelOf, slotInputFor } from "./listing";
import { notifyCandidateChange } from "./notices";
import { bookingRulesSchema, bookingWindow, type BookingRules } from "./rules";
import { checkSlot, type Slot } from "./slots";

/**
 * The candidate moving or cancelling their own booking. It goes through the
 * interviews service, so the calendar, video meeting, emails and records follow
 * as for any change. The old time is freed and the new one taken by one update
 * of one row. The caller has verified the link; this checks everything else.
 *
 * Every request names the interview and the time the candidate was looking at:
 * anything that changed since is refused, and the same request twice does
 * nothing the second time.
 */

const log = createLogger("interview-booking");

const DAY_MS = 86_400_000;

export type MoveOutcome =
  | { status: "moved"; repeated: boolean }
  | { status: "taken" | "changed" | "closed" | ChangeRefusal };

export type CancelOutcome =
  | { status: "cancelled"; repeated: boolean }
  | { status: "changed" | "closed" | Exclude<ChangeRefusal, "limit"> };

type Seen = {
  invitationId: string;
  tokenVersion: number;
  interviewId: string;
  /** The start time on the candidate's screen. */
  from: Date;
};

type Tx = Parameters<SlotGuard["claim"]>[0];

class Refused<T> extends Error {
  constructor(readonly outcome: T) {
    super("refused");
    this.name = "ChangeRefused";
  }
}

const fullName = (context: InvitationContext) =>
  `${context.candidate.firstName} ${context.candidate.lastName}`.trim();

const teamOn = (people: readonly InterviewPerson[]) => ({
  interviewerIds: people.filter((person) => person.role !== "observer").map((person) => person.userId),
  observerIds: people.filter((person) => person.role === "observer").map((person) => person.userId),
});

/** Read with its link checked; null when it no longer is the booking they saw. */
async function load(seen: Seen): Promise<{ context: InvitationContext; rules: BookingRules; interview: Interview } | null> {
  const context = await loadInvitationContext(seen.invitationId);
  if (!context || context.invitation.tokenVersion !== seen.tokenVersion) return null;
  const rules = bookingRulesSchema.safeParse(context.invitation.rules);
  if (!rules.success || context.interview?.id !== seen.interviewId) return null;
  return { context, rules: rules.data, interview: context.interview };
}

/** Application first: a decision on it takes the same row. */
async function lockApplicationRow(tx: Tx, invitation: InvitationContext["invitation"]) {
  await tx
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.workspaceId, invitation.workspaceId), eq(applications.id, invitation.applicationId)))
    .for("share");
}

async function lockedContext(tx: Tx, seen: Seen) {
  await tx
    .select({ id: interviewInvitations.id })
    .from(interviewInvitations)
    .where(eq(interviewInvitations.id, seen.invitationId))
    .for("update");
  const context = await loadInvitationContext(seen.invitationId, tx);
  if (!context || context.invitation.tokenVersion !== seen.tokenVersion) return null;
  return context;
}

async function assignmentFor(
  tx: Tx,
  slot: Slot,
  rules: BookingRules,
  current: ReturnType<typeof teamOn>,
  leadId: string | null,
  workspaceId: string,
): Promise<Assignment | null> {
  // Whoever is on it already stays, as far as the groups allow.
  const staying = slot.eligible.map((ids, index) => {
    const kept = ids.filter((id) => current.interviewerIds.includes(id));
    return rules.groups[index]!.mode === "one" && kept.length > 0 ? kept : ids;
  });
  const chosen =
    chooseAssignment(rules.groups, staying, new Map()) ??
    chooseAssignment(rules.groups, slot.eligible, new Map());
  if (!chosen) return null;
  const attending = [chosen.interviewerId, ...chosen.panelIds];
  const lead = leadId && attending.includes(leadId) ? leadId : chosen.interviewerId;
  const watching = [...new Set([...current.observerIds, ...chosen.observerIds])].filter(
    (id) => !attending.includes(id),
  );
  const active = watching.length
    ? await tx
        .select({ userId: member.userId })
        .from(member)
        .where(
          and(
            eq(member.organizationId, workspaceId),
            eq(member.status, "active"),
            inArray(member.userId, watching),
          ),
        )
    : [];
  return {
    interviewerId: lead,
    panelIds: attending.filter((id) => id !== lead),
    observerIds: active.map((row) => row.userId),
  };
}

export async function moveBooking(
  input: Seen & { to: Date; timeZone: string; reason: string | null; now?: Date },
): Promise<MoveOutcome> {
  const now = input.now ?? new Date();
  const found = await load(input);
  if (!found) return { status: "closed" };
  const { context, rules, interview } = found;
  const { id, workspaceId, applicationId, candidateId } = context.invitation;
  const state = candidateInvitationState(context, now);
  if (state !== "booked") return { status: "closed" };
  // The same request again, or already there.
  if (interview.scheduledAt.getTime() === input.to.getTime()) return { status: "moved", repeated: true };

  const previousPeople = await loadInterviewPeople({ workspaceId, interviewId: interview.id });
  const current = teamOn(previousPeople);
  await refreshExternalCalendars({
    workspaceId,
    userIds: [...new Set([...panelOf(rules), ...current.interviewerIds])],
    window: bookingWindow(rules, now),
  });
  const guard: SlotGuard = {
    lockUserIds: [...new Set([...panelOf(rules), ...current.interviewerIds])],
    candidateTimeZone: input.timeZone,

    async claim(tx) {
      await lockApplicationRow(tx, context.invitation);
      const fresh = await lockedContext(tx, input);
      const made = fresh?.interview;
      if (!fresh || made?.id !== input.interviewId || candidateInvitationState(fresh, now) !== "booked") {
        throw new Refused<MoveOutcome>({ status: "closed" });
      }
      if (made.scheduledAt.getTime() === input.to.getTime()) return { existing: made, heldRejection: fresh.held };
      if (made.scheduledAt.getTime() !== input.from.getTime()) throw new Refused<MoveOutcome>({ status: "changed" });
      const policy = changePolicy(rules, fresh.invitation.rescheduleCount, made.scheduledAt, now);
      if (policy.reschedule !== "ok") throw new Refused<MoveOutcome>({ status: policy.reschedule });
      // Rules changed while the page was open: what the candidate saw no longer applies.
      if (JSON.stringify(fresh.invitation.rules) !== JSON.stringify(context.invitation.rules)) {
        throw new Refused<MoveOutcome>({ status: "changed" });
      }
      const lockKey = `candidate-booking:${workspaceId}:${candidateId}`;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
      return { existing: null, heldRejection: fresh.held };
    },

    async resolve(tx) {
      const [row] = await tx.select().from(interviews).where(eq(interviews.id, input.interviewId));
      const people = teamOn(await loadInterviewPeople({ workspaceId, interviewId: input.interviewId, database: tx }));
      const within = movedRules(rules, row!, people);
      const { input: slotInput } = await slotInputFor({
        workspaceId,
        candidateId,
        rules: within,
        now,
        invitationId: id,
        excludeInterviewId: input.interviewId,
        database: tx,
      });
      const slot = isOffered(context.invitation.offeredSlots, input.to) ? checkSlot(slotInput, input.to) : null;
      const chosen = slot && (await assignmentFor(tx, slot, within, people, row!.interviewerId, workspaceId));
      if (!chosen) throw new Refused<MoveOutcome>({ status: "taken" });
      return chosen;
    },

    async commit(tx) {
      const [booked] = await tx
        .update(interviewInvitations)
        .set({
          rescheduleCount: sql`${interviewInvitations.rescheduleCount} + 1`,
          candidateTimeZone: input.timeZone,
          // Null until the calendar, meeting and emails ran, so a crash is swept.
          effectsCompletedAt: null,
          noteAt: null,
          updatedAt: new Date(),
        })
        .where(and(eq(interviewInvitations.id, id), eq(interviewInvitations.status, "booked")))
        .returning({ id: interviewInvitations.id });
      if (!booked) throw new Refused<MoveOutcome>({ status: "changed" });
      return [];
    },
  };

  const ctx: InterviewContext = { workspaceId, actorUserId: null, via: "candidate" };
  let moved: Interview;
  try {
    const result = await updateInterview(
      ctx,
      interview.id,
      { scheduledAt: input.to },
      { slotGuard: guard, activity: input.reason ? { candidateReason: input.reason } : undefined },
    );
    if (!result.applied) return { status: "moved", repeated: true };
    moved = result.interview;
    await db
      .update(interviewInvitations)
      .set({ effectsCompletedAt: new Date() })
      .where(eq(interviewInvitations.id, id));
  } catch (error) {
    if (error instanceof Refused) return error.outcome as MoveOutcome;
    if (error instanceof InterviewServiceError) {
      if (error.code === "interviewer_conflict" || error.code === "time_in_past") return { status: "taken" };
      if (error.code === "stale" || error.code === "not_scheduled") return { status: "changed" };
      if (error.code === "candidate_inactive") return { status: "closed" };
    }
    // The move may be committed and something after it failed: say what is true.
    const after = await loadInvitationContext(id);
    if (after?.interview?.scheduledAt.getTime() !== input.to.getTime()) throw error;
    log.error({ error, invitationId: id }, "move saved, a later step failed");
    moved = after.interview;
  }

  const people = teamOn(await loadInterviewPeople({ workspaceId, interviewId: moved.id }));
  await notifyCandidateChange({
    change: "moved",
    workspaceId,
    invitationId: id,
    applicationId,
    candidateId,
    candidateName: fullName(context),
    jobTitle: context.job.title,
    createdById: context.invitation.createdById,
    interviewId: moved.id,
    at: moved.scheduledAt,
    revision: moved.updatedAt.getTime(),
    // Whoever was taken off it hears too.
    interviewerIds: [...new Set([...people.interviewerIds, ...current.interviewerIds])],
    rejectionPending: context.held,
  });
  return { status: "moved", repeated: false };
}

/** Cancelled by the candidate: on a reopened link, or on one that ends there. */
function cancelledByCandidate(context: InvitationContext): boolean {
  return (
    context.interview?.status === "canceled" &&
    (context.invitation.status === "open" || context.invitation.closeReason === "manual")
  );
}

/**
 * The link may offer a new time when a move was still allowed: cancelling and
 * booking again is a move, and counts as one.
 */
export function reopensAfterCancel(
  rules: BookingRules,
  context: InvitationContext,
): boolean {
  return (
    rules.candidateCanReschedule &&
    context.invitation.rescheduleCount < rules.maxReschedules &&
    context.job.status !== "closed"
  );
}

export async function cancelBooking(
  input: Seen & { reason: string | null; now?: Date },
): Promise<CancelOutcome> {
  const now = input.now ?? new Date();
  const found = await load(input);
  if (!found) return { status: "closed" };
  const { context, rules, interview } = found;
  const { id, workspaceId, applicationId, candidateId } = context.invitation;
  if (cancelledByCandidate(context)) return { status: "cancelled", repeated: true };
  if (candidateInvitationState(context, now) !== "booked") return { status: "closed" };

  const guard: CloseGuard = {
    async claim(tx) {
      await lockApplicationRow(tx, context.invitation);
      await lockApplication(tx, applicationId);
      await tx
        .select({ id: interviewInvitations.id })
        .from(interviewInvitations)
        .where(eq(interviewInvitations.id, id))
        .for("update");
      // And the interview, so it cannot move between this check and the close.
      await tx
        .select({ id: interviews.id })
        .from(interviews)
        .where(eq(interviews.id, input.interviewId))
        .for("update");
      const fresh = await lockedContext(tx, input);
      if (fresh && fresh.interview?.id === input.interviewId && cancelledByCandidate(fresh)) {
        return { existing: true };
      }
      const made = fresh?.interview;
      if (!fresh || made?.id !== input.interviewId || candidateInvitationState(fresh, now) !== "booked") {
        throw new Refused<CancelOutcome>({ status: "closed" });
      }
      if (made.scheduledAt.getTime() !== input.from.getTime()) throw new Refused<CancelOutcome>({ status: "changed" });
      const policy = changePolicy(rules, fresh.invitation.rescheduleCount, made.scheduledAt, now);
      if (policy.cancel !== "ok") throw new Refused<CancelOutcome>({ status: policy.cancel });
      return { existing: false };
    },

    async commit(tx) {
      const fresh = (await loadInvitationContext(id, tx))!;
      // The team may have sent a newer link meanwhile: only one is open at a time.
      const [another] = await tx
        .select({ id: interviewInvitations.id })
        .from(interviewInvitations)
        .where(
          and(
            eq(interviewInvitations.applicationId, applicationId),
            eq(interviewInvitations.status, "open"),
            ne(interviewInvitations.id, id),
            sql`${interviewInvitations.templateId} is not distinct from ${fresh.invitation.templateId}`,
          ),
        )
        .limit(1);
      const reopen = !another && reopensAfterCancel(rules, fresh);
      const until = new Date(Math.max(fresh.invitation.expiresAt.getTime(), now.getTime() + rules.expiryDays * DAY_MS));
      await tx
        .update(interviewInvitations)
        .set(
          reopen
            ? {
                status: "open",
                rescheduleCount: fresh.invitation.rescheduleCount + 1,
                expiresAt: until,
                noteAt: null,
                // A new round of reminders for the reopened link.
                reminderCount: 0,
                lastRemindedAt: null,
                updatedAt: new Date(),
              }
            : { closeReason: "manual", noteAt: null, updatedAt: new Date() },
        )
        .where(eq(interviewInvitations.id, id));
      return [];
    },
  };

  const previousPeople = await loadInterviewPeople({ workspaceId, interviewId: interview.id });
  let closed: Interview;
  try {
    const result = await closeInterview(
      { workspaceId, actorUserId: null, via: "candidate" },
      interview.id,
      "canceled",
      { guard, activity: input.reason ? { candidateReason: input.reason } : undefined },
    );
    if (!result.applied) {
      const after = await load(input);
      return after && cancelledByCandidate(after.context)
        ? { status: "cancelled", repeated: true }
        : { status: "changed" };
    }
    closed = result.interview;
  } catch (error) {
    if (error instanceof Refused) return error.outcome as CancelOutcome;
    if (error instanceof InterviewServiceError && (error.code === "stale" || error.code === "not_scheduled")) {
      return { status: "changed" };
    }
    const after = await load(input);
    if (!after || !cancelledByCandidate(after.context)) throw error;
    log.error({ error, invitationId: id }, "cancellation saved, a later step failed");
    closed = after.interview;
  }

  await notifyCandidateChange({
    change: "canceled",
    workspaceId,
    invitationId: id,
    applicationId,
    candidateId,
    candidateName: fullName(context),
    jobTitle: context.job.title,
    createdById: context.invitation.createdById,
    interviewId: closed.id,
    at: closed.scheduledAt,
    revision: 0,
    interviewerIds: teamOn(previousPeople).interviewerIds,
    rejectionPending: context.held,
  });
  return { status: "cancelled", repeated: false };
}

/**
 * When they may not change it themselves: a note asks the team, exactly as the
 * portal's "ask to reschedule" does.
 */
export async function requestChange(input: Seen & { note: string | null; now?: Date }): Promise<"sent" | "changed" | "closed"> {
  const now = input.now ?? new Date();
  const found = await load(input);
  if (!found || candidateInvitationState(found.context, now) !== "booked") return "closed";
  const { context } = found;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(interviews)
      .where(and(eq(interviews.workspaceId, context.invitation.workspaceId), eq(interviews.id, input.interviewId)))
      .for("update");
    if (!row || row.status !== "scheduled" || row.scheduledAt.getTime() !== input.from.getTime()) return "changed";
    await askToReschedule(tx, { interview: row, candidateName: fullName(context), note: input.note, via: "candidate" });
    return "sent";
  });
}
