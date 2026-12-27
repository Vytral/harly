import "server-only";

import { and, eq, gt, inArray, isNull, lt, ne, sql } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  interviewHolds,
  interviewInvitations,
  jobs,
  type InterviewInvitation,
  type TimeSlot,
} from "@harly/db";

import { lockInterviewerSchedule } from "@/features/interviews/booking-lock";
import { pendingRejectionNotices } from "@/features/portal/rejection-visibility";

import { chooseAssignment } from "./assign";
import { panelOf, slotInputFor } from "./listing";
import type { BookingRules } from "./rules";
import { checkSlot } from "./slots";

/**
 * Times reserved for an invitation that offers specific ones. A hold counts
 * only while its invitation can still be booked, so nothing stays blocked when
 * a link lapses or its application closes before any sweep runs.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Database = Pick<typeof db, "select">;

export type LiveHold = { invitationId: string; userId: string; start: Date; end: Date };

export async function liveHolds(input: {
  workspaceId: string;
  userIds: string[];
  from: Date;
  to: Date;
  excludeInvitationId?: string;
  database?: Database;
}): Promise<LiveHold[]> {
  const database = input.database ?? db;
  if (input.userIds.length === 0) return [];
  const rows = await database
    .select({
      invitationId: interviewHolds.invitationId,
      userId: interviewHolds.userId,
      start: interviewHolds.startsAt,
      end: interviewHolds.endsAt,
      applicationId: applications.id,
      applicationStatus: applications.status,
    })
    .from(interviewHolds)
    .innerJoin(interviewInvitations, eq(interviewInvitations.id, interviewHolds.invitationId))
    .innerJoin(applications, eq(applications.id, interviewInvitations.applicationId))
    .innerJoin(candidates, and(eq(candidates.id, interviewInvitations.candidateId), isNull(candidates.deletedAt)))
    .innerJoin(jobs, and(eq(jobs.id, interviewInvitations.jobId), isNull(jobs.deletedAt)))
    .where(
      and(
        eq(interviewHolds.workspaceId, input.workspaceId),
        inArray(interviewHolds.userId, input.userIds),
        lt(interviewHolds.startsAt, input.to),
        gt(interviewHolds.endsAt, input.from),
        eq(interviewInvitations.status, "open"),
        gt(interviewInvitations.expiresAt, sql`now()`),
        ne(jobs.status, "closed"),
        inArray(applications.status, ["active", "rejected"]),
        input.excludeInvitationId ? ne(interviewHolds.invitationId, input.excludeInvitationId) : undefined,
      ),
    );
  // A rejection nobody has sent yet keeps the link, so it keeps its times too.
  const rejected = rows.filter((row) => row.applicationStatus === "rejected").map((row) => row.applicationId);
  const held = rejected.length
    ? await pendingRejectionNotices(input.workspaceId, rejected, new Date(), database as typeof db)
    : new Map<string, Date>();
  return rows
    .filter((row) => row.applicationStatus === "active" || held.has(row.applicationId))
    .map(({ invitationId, userId, start, end }) => ({ invitationId, userId, start, end }));
}

export class SlotTakenError extends Error {
  constructor() {
    super("slot_taken");
    this.name = "SlotTakenError";
  }
}

export async function releaseHolds(tx: Tx, workspaceId: string, invitationId: string): Promise<void> {
  await tx
    .delete(interviewHolds)
    .where(and(eq(interviewHolds.workspaceId, workspaceId), eq(interviewHolds.invitationId, invitationId)));
}

/**
 * Reserve every offered time, or refuse all of them. Takes the interviewer
 * locks of bookings and manual scheduling, then checks each time against what
 * is committed. Only the people needed to staff a time are held: everyone who
 * must attend and one of each "one of" group.
 */
export async function holdOfferedSlots(
  tx: Tx,
  invitation: Pick<InterviewInvitation, "id" | "workspaceId" | "candidateId">,
  rules: BookingRules,
  offered: readonly TimeSlot[],
): Promise<void> {
  const { id, workspaceId, candidateId } = invitation;
  for (const userId of panelOf(rules).sort()) await lockInterviewerSchedule(tx, workspaceId, userId);
  await releaseHolds(tx, workspaceId, id);
  const { input } = await slotInputFor({
    workspaceId,
    candidateId,
    rules,
    now: new Date(),
    invitationId: id,
    database: tx,
  });
  const values = offered.flatMap((offer) => {
    const startsAt = new Date(offer.start);
    const slot = checkSlot(input, startsAt);
    const chosen = slot && chooseAssignment(rules.groups, slot.eligible, new Map());
    if (!slot || !chosen) throw new SlotTakenError();
    return [chosen.interviewerId, ...chosen.panelIds].map((userId) => ({
      workspaceId,
      invitationId: id,
      userId,
      startsAt: new Date(startsAt.getTime() - rules.bufferBeforeMins * 60_000),
      endsAt: new Date(slot.endsAt.getTime() + rules.bufferAfterMins * 60_000),
    }));
  });
  if (values.length > 0) await tx.insert(interviewHolds).values(values);
}
