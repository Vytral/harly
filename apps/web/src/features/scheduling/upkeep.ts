import "server-only";

import { and, eq, lte, sql } from "drizzle-orm";

import { isDemoMode } from "@harly/config";
import { db, interviewHolds, interviewInvitations } from "@harly/db";

import { resolveCandidateReplyTo } from "@/lib/email/reply-to";
import { createLogger } from "@/lib/logger";
import { persistDomainEvent } from "@/server/events/emit";

import {
  candidateInvitationState,
  loadInvitationContext,
  type InvitationContext,
} from "./candidate-state";
import { publishInvitationEvents } from "./announce";
import { invitationEventPayload } from "./events";
import { enqueueInvitationEmail } from "./invitation-email";
import { isOffered, slotInputFor } from "./listing";
import { notifyExpired, notifyTimesNeeded } from "./notices";
import { bookingRulesSchema } from "./rules";
import { candidateSlots, computeSlots } from "./slots";
import { deadline, TICK_BATCH, type TickOptions } from "./tick";

/**
 * Invitations nobody answered: the candidate is reminded on the days the rules
 * name (counted from when the link was last opened), and the link expires.
 * A held rejection changes nothing here (`candidateInvitationState`).
 *
 * After a scheduler outage nothing about the past is sent: days missed together
 * make one reminder, and none for a link about to end or already ended.
 */

const log = createLogger("interview-invitations");

/** A link ending sooner than this is not worth a reminder. */
export const REMINDER_MIN_LEFT_MS = 2 * 3_600_000;

export async function remindUnbookedInvitations(options: TickOptions = {}): Promise<number> {
  if (isDemoMode()) return 0;
  const now = options.now ?? new Date();
  const spent = deadline(options);
  const at = now.toISOString();
  // Days are spans of 24 hours, so a clock change moves nothing.
  const rows = (await db.execute(sql`
    select "id", "due_count" from (
      select inv."id", inv."expires_at", days."due_count",
        row_number() over (partition by inv."workspace_id" order by inv."expires_at") as "turn"
      from "interview_invitations" inv
      join "applications" a on a."id" = inv."application_id"
      join "candidates" c on c."id" = inv."candidate_id" and c."deleted_at" is null
      cross join lateral (
        select count(*)::int as "due_count"
        from jsonb_array_elements_text(inv."rules"->'reminderDays') d
        where inv."expires_at" - ((inv."rules"->>'expiryDays')::int - d::int) * interval '24 hours' <= ${at}::timestamptz
      ) days
      where inv."status" = 'open' and inv."note_at" is null
        and inv."expires_at" > ${new Date(now.getTime() + REMINDER_MIN_LEFT_MS).toISOString()}::timestamptz
        and a."status" in ('active', 'rejected')
        and days."due_count" > inv."reminder_count"
        -- A link the team passed on by hand is theirs to chase.
        and exists (
          select 1 from "email_outbox" o
          where o."workspace_id" = inv."workspace_id"
            and o."dedupe_key" >= 'interview-invitation:' || inv."id"::text || ':0'
            and o."dedupe_key" < 'interview-invitation:' || inv."id"::text || ':a'
            and o."status" = 'sent'
        )
        ${options.only ? sql`and inv."workspace_id" = ${options.only.workspaceId}` : sql``}
    ) due
    order by "turn", "expires_at"
    limit ${options.limit ?? TICK_BATCH}
  `)) as unknown as Array<{ id: string; due_count: number }>;

  let reminded = 0;
  for (const row of rows) {
    if (spent()) break;
    try {
      if (await remindOne(row.id, row.due_count, now)) reminded += 1;
    } catch (error) {
      log.error({ error, invitationId: row.id }, "invitation reminder failed");
    }
  }
  return reminded;
}

async function hasTimes(context: InvitationContext, now: Date): Promise<boolean | null> {
  const { invitation } = context;
  const rules = bookingRulesSchema.safeParse(invitation.rules);
  if (!rules.success) return null;
  const { input } = await slotInputFor({
    workspaceId: invitation.workspaceId,
    candidateId: invitation.candidateId,
    rules: rules.data,
    now,
    invitationId: invitation.id,
  });
  return candidateSlots(computeSlots(input)).some((slot) =>
    isOffered(invitation.offeredSlots, slot.startsAt),
  );
}

async function remindOne(invitationId: string, dueCount: number, now: Date): Promise<boolean> {
  const context = await loadInvitationContext(invitationId);
  if (!context || candidateInvitationState(context, now) !== "open") return false;
  const { invitation } = context;
  const available = await hasTimes(context, now);
  if (available === null) return false;
  const replyTo = available
    ? await resolveCandidateReplyTo({
        workspaceId: invitation.workspaceId,
        applicationId: invitation.applicationId,
      })
    : null;

  // The claim and what it sends commit together: a crash loses neither.
  const done = await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(interviewInvitations)
      .set({ reminderCount: dueCount, lastRemindedAt: now, updatedAt: sql`${interviewInvitations.updatedAt}` })
      .where(
        and(
          eq(interviewInvitations.id, invitationId),
          eq(interviewInvitations.status, "open"),
          eq(interviewInvitations.reminderCount, invitation.reminderCount),
          eq(interviewInvitations.tokenVersion, invitation.tokenVersion),
        ),
      )
      .returning();
    if (!claimed) return null;
    if (!available) {
      return {
        event: await persistDomainEvent(tx, {
          name: "interview_invitation.times_needed",
          workspaceId: claimed.workspaceId,
          aggregateType: "interview_invitation",
          aggregateId: claimed.id,
          payload: { ...invitationEventPayload(claimed), reason: "no_slots" },
        }),
      };
    }
    await enqueueInvitationEmail(
      {
        invitation: claimed,
        candidate: context.candidate,
        companyName: context.companyName,
        jobTitle: context.job.title,
        occurrence: `reminder:${dueCount}:${claimed.expiresAt.getTime()}`,
        reminder: true,
        replyTo,
      },
      tx as unknown as typeof db,
    );
    return { event: null };
  });
  if (!done) return false;
  if (!done.event) return true;
  await publishInvitationEvents([done.event]);
  await notifyTimesNeeded({
    ...subjectOf(context),
    noteAt: now,
    reason: "no_slots",
  });
  return false;
}

function subjectOf(context: InvitationContext) {
  const { invitation, candidate, job } = context;
  return {
    workspaceId: invitation.workspaceId,
    invitationId: invitation.id,
    applicationId: invitation.applicationId,
    candidateId: invitation.candidateId,
    candidateName: `${candidate.firstName} ${candidate.lastName}`.trim(),
    jobTitle: job.title,
    createdById: invitation.createdById,
  };
}

/**
 * Close the open links past their end, free what they held and tell the sender.
 * Closed applications are left to the revocation.
 */
export async function expireInvitations(options: TickOptions = {}): Promise<number> {
  const now = options.now ?? new Date();
  const spent = deadline(options);
  const rows = (await db.execute(sql`
    select "id" from (
      select inv."id", inv."expires_at",
        row_number() over (partition by inv."workspace_id" order by inv."expires_at") as "turn"
      from "interview_invitations" inv
      where inv."status" = 'open' and inv."expires_at" <= ${now.toISOString()}::timestamptz
        ${options.only ? sql`and inv."workspace_id" = ${options.only.workspaceId}` : sql``}
    ) due
    order by "turn", "expires_at"
    limit ${options.limit ?? TICK_BATCH}
  `)) as unknown as Array<{ id: string }>;

  let expired = 0;
  for (const { id } of rows) {
    if (spent()) break;
    try {
      const context = await loadInvitationContext(id);
      if (!context || (context.applicationStatus !== "active" && !context.held)) continue;
      const event = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(interviewInvitations)
          .set({ status: "expired", updatedAt: now })
          .where(
            and(
              eq(interviewInvitations.id, id),
              eq(interviewInvitations.status, "open"),
              lte(interviewInvitations.expiresAt, now),
            ),
          )
          .returning();
        if (!row) return null;
        await tx.delete(interviewHolds).where(eq(interviewHolds.invitationId, id));
        // Nobody is told about a link of a candidate in the trash.
        if (!context.candidate.deletedAt) {
          await notifyExpired({ ...subjectOf(context), expiresAt: row.expiresAt }, tx);
        }
        return persistDomainEvent(tx, {
          name: "interview_invitation.expired",
          workspaceId: row.workspaceId,
          aggregateType: "interview_invitation",
          aggregateId: row.id,
          payload: { ...invitationEventPayload(row), reason: "expired" },
        });
      });
      if (!event) continue;
      await publishInvitationEvents([event]);
      expired += 1;
    } catch (error) {
      log.error({ error, invitationId: id }, "invitation expiry failed");
    }
  }
  return expired;
}
