import "server-only";

import { and, eq, inArray, ne, sql } from "drizzle-orm";

import {
  applications,
  db,
  interviewHolds,
  interviewInvitations,
  interviewParticipants,
  interviews,
  member,
} from "@harly/db";

import { InterviewServiceError } from "@/features/interviews/errors";
import { createInterview, type SlotGuard } from "@/features/interviews/lifecycle";
import { createLogger } from "@/lib/logger";
import { persistDomainEvent } from "@/server/events/emit";

import { chooseAssignment, type AssigneeLoad } from "./assign";
import { refreshExternalCalendars } from "./availability";
import {
  candidateInvitationState,
  loadInvitationContext,
  type InvitationContext,
} from "./candidate-state";
import { invitationEventPayload } from "./events";
import { everyoneOn, isOffered, panelOf, slotInputFor } from "./listing";
import { notifyBooked } from "./notices";
import { bookingRulesSchema, bookingWindow, type BookingRules } from "./rules";
import { checkSlot } from "./slots";

/**
 * Booking an offered time. One transaction locks the application, the
 * invitation, the candidate and every possible interviewer, then re-checks the
 * time against what is committed. The interviewer locks are the ones manual
 * scheduling takes, so the two cannot cross either.
 */

const log = createLogger("interview-booking");

const FORTNIGHT_MS = 14 * 86_400_000;

export type BookingOutcome =
  /** `repeated`: it was booked already, at this time or another. */
  | { status: "booked"; repeated: boolean }
  | { status: "taken" }
  | { status: "closed" }
  | { status: "expired" };

class Refused extends Error {
  constructor(readonly outcome: BookingOutcome) {
    super(outcome.status);
    this.name = "BookingRefused";
  }
}

type Tx = Parameters<SlotGuard["claim"]>[0];

/** The outcome for an invitation that cannot be booked, or null when it can. */
function settled(context: InvitationContext | null, tokenVersion: number, now: Date): BookingOutcome | null {
  if (!context || context.invitation.tokenVersion !== tokenVersion) return { status: "closed" };
  const state = candidateInvitationState(context, now);
  if (state === "open") return null;
  if (state === "booked") return { status: "booked", repeated: true };
  return { status: state === "cancelled" ? "closed" : state };
}

async function assigneeLoads(
  tx: Tx,
  workspaceId: string,
  userIds: string[],
  now: Date,
): Promise<Map<string, AssigneeLoad>> {
  if (userIds.length === 0) return new Map();
  const until = new Date(now.getTime() + FORTNIGHT_MS);
  const rows = await tx
    .select({
      userId: interviewParticipants.userId,
      upcoming: sql<number>`(count(*) filter (where ${interviews.status} = 'scheduled' and ${interviews.scheduledAt} >= ${now.toISOString()} and ${interviews.scheduledAt} < ${until.toISOString()}))::int`,
      last: sql<string | null>`max(${interviews.createdAt}) filter (where ${interviews.source} = 'self_booked')`,
    })
    .from(interviewParticipants)
    .innerJoin(interviews, eq(interviews.id, interviewParticipants.interviewId))
    .where(
      and(
        eq(interviewParticipants.workspaceId, workspaceId),
        inArray(interviewParticipants.userId, userIds),
        ne(interviewParticipants.role, "observer"),
        ne(interviews.status, "canceled"),
      ),
    )
    .groupBy(interviewParticipants.userId);
  return new Map(
    rows.map((row) => [
      row.userId,
      { upcomingCount: row.upcoming, lastAssignedAt: row.last ? new Date(row.last) : null },
    ]),
  );
}

function guardFor(input: {
  seen: InvitationContext;
  rules: BookingRules;
  tokenVersion: number;
  startsAt: Date;
  timeZone: string;
  now: Date;
}): SlotGuard {
  const { rules, startsAt, now } = input;
  const { id, workspaceId, applicationId, candidateId } = input.seen.invitation;
  let offered: InvitationContext["invitation"]["offeredSlots"] = null;

  return {
    lockUserIds: panelOf(rules),
    candidateTimeZone: input.timeZone,

    async claim(tx) {
      // Application first: a decision on it takes the same row.
      await tx
        .select({ id: applications.id })
        .from(applications)
        .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, applicationId)))
        .for("share");
      await tx
        .select({ id: interviewInvitations.id })
        .from(interviewInvitations)
        .where(eq(interviewInvitations.id, id))
        .for("update");
      const context = await loadInvitationContext(id, tx);
      const outcome = settled(context, input.tokenVersion, now);
      if (outcome) {
        const made = context?.interview;
        // The same request again: a double click or a retry.
        if (outcome.status === "booked" && made && made.scheduledAt.getTime() === startsAt.getTime()) {
          return { existing: made, heldRejection: context.held };
        }
        throw new Refused(outcome);
      }
      // Rules changed while the page was open: what the candidate saw no longer applies.
      if (JSON.stringify(context!.invitation.rules) !== JSON.stringify(input.seen.invitation.rules)) {
        throw new Refused({ status: "taken" });
      }
      offered = context!.invitation.offeredSlots;
      const lockKey = `candidate-booking:${workspaceId}:${candidateId}`;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
      return { existing: null, heldRejection: context!.held };
    },

    async resolve(tx) {
      const { input: slotInput } = await slotInputFor({
        workspaceId,
        candidateId,
        rules,
        now,
        invitationId: id,
        database: tx,
      });
      const slot = isOffered(offered, startsAt) ? checkSlot(slotInput, startsAt) : null;
      if (!slot) throw new Refused({ status: "taken" });
      const loads = await assigneeLoads(tx, workspaceId, panelOf(rules), now);
      const chosen = chooseAssignment(rules.groups, slot.eligible, loads);
      if (!chosen) throw new Refused({ status: "taken" });
      const observers = chosen.observerIds.length
        ? await tx
            .select({ userId: member.userId })
            .from(member)
            .where(
              and(
                eq(member.organizationId, workspaceId),
                eq(member.status, "active"),
                inArray(member.userId, chosen.observerIds),
              ),
            )
        : [];
      return { ...chosen, observerIds: observers.map((row) => row.userId) };
    },

    async commit(tx, interview) {
      const [booked] = await tx
        .update(interviewInvitations)
        .set({
          status: "booked",
          interviewId: interview.id,
          candidateTimeZone: input.timeZone,
          // Set again once this booking's effects have run.
          effectsCompletedAt: null,
          updatedAt: new Date(),
        })
        .where(and(eq(interviewInvitations.id, id), eq(interviewInvitations.status, "open")))
        .returning();
      if (!booked) throw new Refused({ status: "taken" });
      await tx
        .delete(interviewHolds)
        .where(and(eq(interviewHolds.workspaceId, workspaceId), eq(interviewHolds.invitationId, id)));
      return [
        await persistDomainEvent(tx, {
          name: "interview_invitation.booked",
          causedByPerson: true,
          workspaceId,
          aggregateType: "interview_invitation",
          aggregateId: id,
          payload: {
            ...invitationEventPayload(booked),
            interviewId: interview.id,
            startsAt: interview.scheduledAt.toISOString(),
          },
        }),
      ];
    },
  };
}

/**
 * Book `startsAt` on an invitation whose link has been verified. Safe to repeat:
 * one invitation never makes a second interview.
 */
export async function bookInvitation(input: {
  invitationId: string;
  tokenVersion: number;
  startsAt: Date;
  timeZone: string;
  now?: Date;
}): Promise<BookingOutcome> {
  const now = input.now ?? new Date();
  const seen = await loadInvitationContext(input.invitationId);
  const early = settled(seen, input.tokenVersion, now);
  if (early) return early;
  const context = seen!;
  const { invitation } = context;
  const parsed = bookingRulesSchema.safeParse(invitation.rules);
  if (!parsed.success) {
    log.error({ invitationId: invitation.id }, "invitation has unreadable rules");
    return { status: "closed" };
  }
  const rules = parsed.data;

  await refreshExternalCalendars({
    workspaceId: invitation.workspaceId,
    userIds: panelOf(rules),
    window: bookingWindow(rules, now),
  });

  let interviewId: string;
  try {
    const result = await createInterview(
      { workspaceId: invitation.workspaceId, actorUserId: null, via: "candidate" },
      {
        applicationId: invitation.applicationId,
        candidateId: invitation.candidateId,
        title: rules.publicName,
        type: rules.type,
        mode: rules.mode,
        scheduledAt: input.startsAt,
        durationMins: rules.durationMins,
        location: rules.location,
        candidateMessage: rules.candidateMessage,
        bufferBeforeMins: rules.bufferBeforeMins,
        bufferAfterMins: rules.bufferAfterMins,
      },
      {
        source: "self_booked",
        meetingProvider: rules.provider,
        timeZone: input.timeZone,
        slotGuard: guardFor({
          seen: context,
          rules,
          tokenVersion: input.tokenVersion,
          startsAt: input.startsAt,
          timeZone: input.timeZone,
          now,
        }),
      },
    );
    if (!result.applied) return { status: "booked", repeated: true };
    interviewId = result.interview.id;
    await db
      .update(interviewInvitations)
      .set({ effectsCompletedAt: new Date() })
      .where(eq(interviewInvitations.id, invitation.id));
  } catch (error) {
    if (error instanceof Refused) return error.outcome;
    if (error instanceof InterviewServiceError) {
      if (error.code === "interviewer_conflict" || error.code === "time_in_past") return { status: "taken" };
      if (error.code === "application_closed" || error.code === "application_not_found") return { status: "closed" };
    }
    // The booking may be committed and something after it failed: say what is true.
    const after = await loadInvitationContext(invitation.id);
    if (after?.invitation.status !== "booked" || !after.interview) throw error;
    log.error({ error, invitationId: invitation.id }, "booking saved, a later step failed");
    interviewId = after.interview.id;
  }

  const people = await db
    .select({ userId: interviewParticipants.userId })
    .from(interviewParticipants)
    .where(eq(interviewParticipants.interviewId, interviewId));
  const attending = new Set(everyoneOn(rules));
  await notifyBooked({
    workspaceId: invitation.workspaceId,
    invitationId: invitation.id,
    applicationId: invitation.applicationId,
    candidateId: invitation.candidateId,
    candidateName: `${context.candidate.firstName} ${context.candidate.lastName}`.trim(),
    jobTitle: context.job.title,
    createdById: invitation.createdById,
    interviewId,
    interviewerIds: people.map((row) => row.userId).filter((userId) => attending.has(userId)),
    rejectionPending: context.held,
  });
  return { status: "booked", repeated: false };
}
