import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { interviewInvitations } from "@harly/db";

import type { CreateInterviewOptions } from "@/features/interviews/lifecycle";
import { persistDomainEvent } from "@/server/events/emit";

import { authorizeScheduling, SchedulingError, type SchedulingContext } from "./access";
import { invitationEventPayload } from "./events";
import { releaseHolds } from "./holds";

/**
 * "Book on their behalf": the team schedules the interview and the invitation
 * closes in the same transaction. If the candidate booked in the meantime, the
 * whole thing is refused, so they never get two interviews.
 */
export async function closingInvitation(
  ctx: SchedulingContext,
  invitationId: string,
  applicationId: string,
): Promise<NonNullable<CreateInterviewOptions["closing"]>> {
  await authorizeScheduling(ctx);
  const theirs = and(
    eq(interviewInvitations.workspaceId, ctx.workspaceId),
    eq(interviewInvitations.id, invitationId),
    eq(interviewInvitations.applicationId, applicationId),
  );
  return {
    // Before the interviewer locks, in the order bookings take them.
    async claim(tx) {
      const [open] = await tx
        .select({ id: interviewInvitations.id })
        .from(interviewInvitations)
        .where(and(theirs, inArray(interviewInvitations.status, ["open", "expired"])))
        .for("update");
      if (!open) throw new SchedulingError("not_open");
    },
    // The interview keeps the link to its invitation: its type and whether
    // interviewer names are shown come from it.
    async commit(tx, interview) {
      const [closed] = await tx
        .update(interviewInvitations)
        .set({ status: "revoked", closeReason: "booked_manually", interviewId: interview.id, updatedAt: new Date() })
        .where(theirs)
        .returning();
      await releaseHolds(tx, ctx.workspaceId, invitationId);
      return [
        await persistDomainEvent(tx, {
          name: "interview_invitation.revoked",
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorUserId,
          aggregateType: "interview_invitation",
          aggregateId: invitationId,
          payload: { ...invitationEventPayload(closed!), reason: "booked_manually" },
        }),
      ];
    },
  };
}
