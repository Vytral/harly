import "server-only";

import { and, desc, eq, sql } from "drizzle-orm";

import { isDemoMode } from "@harly/config";
import {
  activityEvents,
  db,
  emailOutbox,
  interviewInvitations,
  interviewParticipants,
  interviewSyncs,
  rateLimitBuckets,
} from "@harly/db";

import { candidateInvitationState, loadInvitationContext } from "@/features/scheduling/candidate-state";
import { everyoneOn } from "@/features/scheduling/listing";
import {
  notifyBooked,
  notifyCandidateChange,
  notifyEffectsFailed,
} from "@/features/scheduling/notices";
import { bookingRulesSchema } from "@/features/scheduling/rules";
import { deadline, TICK_BATCH, type TickOptions } from "@/features/scheduling/tick";
import { createLogger } from "@/lib/logger";

import { NOTHING_CHANGED } from "./change";
import { runInterviewEffects } from "./delivery";
import { queueLinkEmail } from "./link-email";

/**
 * What a booking owes after it is saved (video meeting, calendar, emails), for
 * the cases the request did not finish: the process died, or the link arrived
 * after the confirmation had gone. Only self-booked interviews: nobody was
 * there to see a warning.
 */

const log = createLogger("interview-effects");

/** A booking is left to its own request this long. */
export const EFFECTS_GRACE_MS = 2 * 60_000;
export const MAX_EFFECT_ATTEMPTS = 6;
/** The wait after the first attempt; it doubles with every other one. */
const FIRST_RETRY_MS = 5 * 60_000;

/**
 * Attempts are counted in the generic bucket table: `count` of them, the next
 * not before `reset_at`. One count per booked time, so a move starts over.
 */
const attemptsKey = (interview: { id: string; scheduledAt: Date }) =>
  `interview-effects:${interview.id}:${Math.floor(interview.scheduledAt.getTime() / 1000)}`;

/**
 * Take the next attempt, or nothing when another scheduler holds it or it is
 * not due. One past the maximum is handed out once: the one that gives up.
 */
async function claimAttempt(
  database: Pick<typeof db, "insert">,
  key: string,
  now: Date,
): Promise<number | null> {
  const at = now.toISOString();
  const [row] = await database
    .insert(rateLimitBuckets)
    .values({ key, count: 1, resetAt: new Date(now.getTime() + FIRST_RETRY_MS), updatedAt: now })
    .onConflictDoUpdate({
      target: rateLimitBuckets.key,
      set: {
        count: sql`${rateLimitBuckets.count} + 1`,
        resetAt: sql`${at}::timestamptz + ${FIRST_RETRY_MS / 1000} * power(2, ${rateLimitBuckets.count}) * interval '1 second'`,
        updatedAt: now,
      },
      setWhere: sql`${rateLimitBuckets.resetAt} <= ${at}::timestamptz and ${rateLimitBuckets.count} <= ${MAX_EFFECT_ATTEMPTS}`,
    })
    .returning({ count: rateLimitBuckets.count });
  return row?.count ?? null;
}

const markDone = (invitationId: string, now: Date) =>
  db
    .update(interviewInvitations)
    // `updated_at` is left alone: nothing about the invitation changed.
    .set({ effectsCompletedAt: now, updatedAt: sql`${interviewInvitations.updatedAt}` })
    .where(eq(interviewInvitations.id, invitationId));

export async function completeBookingEffects(
  options: TickOptions = {},
): Promise<{ completed: number; failed: number; gaveUp: number }> {
  const counters = { completed: 0, failed: 0, gaveUp: 0 };
  if (isDemoMode()) return counters;
  const now = options.now ?? new Date();
  const at = now.toISOString();
  const spent = deadline(options);
  const rows = (await db.execute(sql`
    select "invitation_id" from (
      select inv."id" as "invitation_id", inv."updated_at",
        row_number() over (partition by inv."workspace_id" order by inv."updated_at") as "turn"
      from "interview_invitations" inv
      left join "interviews" i on i."id" = inv."interview_id"
      left join "rate_limit_buckets" b
        on b."key" = 'interview-effects:' || i."id"::text || ':' || floor(extract(epoch from i."scheduled_at"))::bigint
      where inv."status" = 'booked' and inv."effects_completed_at" is null
        and inv."updated_at" <= ${new Date(now.getTime() - EFFECTS_GRACE_MS).toISOString()}::timestamptz
        and (b."key" is null or (b."reset_at" <= ${at}::timestamptz and b."count" <= ${MAX_EFFECT_ATTEMPTS}))
        -- A provider call of this interview is under way, here or in the retry ledger.
        and not exists (
          select 1 from "interview_syncs" s
          where s."interview_id" = inv."interview_id"
            and s."locked_at" > ${new Date(now.getTime() - 10 * 60_000).toISOString()}::timestamptz
        )
        ${options.only ? sql`and inv."workspace_id" = ${options.only.workspaceId}` : sql``}
    ) due
    order by "turn", "updated_at"
    limit ${options.limit ?? TICK_BATCH}
  `)) as unknown as Array<{ invitation_id: string }>;

  for (const row of rows) {
    if (spent()) break;
    try {
      const outcome = await completeOne(row.invitation_id, now);
      if (outcome) counters[outcome] += 1;
    } catch (error) {
      counters.failed += 1;
      log.error({ error, invitationId: row.invitation_id }, "booking effects failed");
    }
  }
  return counters;
}

async function completeOne(
  invitationId: string,
  now: Date,
): Promise<"completed" | "failed" | "gaveUp" | null> {
  const context = await loadInvitationContext(invitationId);
  if (!context) return null;
  const { invitation, interview } = context;
  // Cancelled, already started, or closed to the candidate: nothing is owed any more.
  if (!interview || interview.scheduledAt <= now || candidateInvitationState(context, now) !== "booked") {
    await markDone(invitationId, now);
    return null;
  }
  const rules = bookingRulesSchema.safeParse(invitation.rules);
  const attending = new Set(rules.success ? everyoneOn(rules.data) : []);
  const people = await db
    .select({ userId: interviewParticipants.userId })
    .from(interviewParticipants)
    .where(eq(interviewParticipants.interviewId, interview.id));
  const subject = {
    workspaceId: invitation.workspaceId,
    invitationId,
    applicationId: invitation.applicationId,
    candidateId: invitation.candidateId,
    candidateName: `${context.candidate.firstName} ${context.candidate.lastName}`.trim(),
    jobTitle: context.job.title,
    createdById: invitation.createdById,
    interviewId: interview.id,
    interviewerIds: people.map((row) => row.userId).filter((userId) => attending.has(userId)),
  };

  const attempt = await db.transaction(async (tx) => {
    const count = await claimAttempt(tx, attemptsKey(interview), now);
    if (count === null || count <= MAX_EFFECT_ATTEMPTS) return count;
    await tx.insert(activityEvents).values({
      workspaceId: invitation.workspaceId,
      entityType: "application",
      entityId: invitation.applicationId,
      type: "interview.effects_failed",
      metadata: { interviewId: interview.id },
    });
    await notifyEffectsFailed({ ...subject, what: "effects", occurrence: interview.scheduledAt.getTime() }, tx);
    return count;
  });
  if (attempt === null) return null;
  if (attempt > MAX_EFFECT_ATTEMPTS) return "gaveUp";

  const move = await lastMove(invitation.workspaceId, invitation.applicationId, interview.id);
  // Moved since it was booked: it is an update of what exists. A meeting that
  // was already tried for the new time belongs to the retry ledger.
  const meetingTried = move ? await meetingTriedSince(interview.id, move.at) : false;
  await runInterviewEffects({
    workspaceId: invitation.workspaceId,
    actorUserId: null,
    interview,
    // What the row already holds is kept: a meeting that exists is not made again.
    previous: meetingTried ? { ...interview, zoomMeetingId: null, teamsMeetingId: null } : interview,
    action: move ? "updated" : "scheduled",
    change: move ? { ...NOTHING_CHANGED, time: true } : NOTHING_CHANGED,
    meetingProvider: rules.success ? rules.data.provider : undefined,
    notifyCandidate: true,
    candidateTimeZone: invitation.candidateTimeZone,
    via: "candidate",
    resume: { since: move?.at },
  });
  // The email is queued without throwing when it cannot be: check it exists.
  const kind = move ? "interview.rescheduled" : "interview.scheduled";
  if (context.candidate.email && !(await emailQueued(kind, interview, move?.at))) return "failed";

  await markDone(invitationId, now);
  await db.delete(rateLimitBuckets).where(eq(rateLimitBuckets.key, attemptsKey(interview)));
  if (move?.byCandidate) {
    await notifyCandidateChange({
      ...subject,
      change: "moved",
      at: interview.scheduledAt,
      revision: interview.updatedAt.getTime(),
      rejectionPending: context.held,
    });
  } else {
    await notifyBooked({ ...subject, rejectionPending: context.held });
  }
  return "completed";
}

/** The latest change of time or place recorded for the interview. */
async function lastMove(workspaceId: string, applicationId: string, interviewId: string) {
  const [row] = await db
    .select({ at: activityEvents.createdAt, metadata: activityEvents.metadata })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.workspaceId, workspaceId),
        eq(activityEvents.entityType, "application"),
        eq(activityEvents.entityId, applicationId),
        eq(activityEvents.type, "interview.rescheduled"),
        sql`${activityEvents.metadata}->>'interviewId' = ${interviewId}`,
      ),
    )
    .orderBy(desc(activityEvents.createdAt))
    .limit(1);
  return row ? { at: row.at, byCandidate: (row.metadata as { via?: string }).via === "candidate" } : null;
}

async function meetingTriedSince(interviewId: string, since: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: interviewSyncs.id })
    .from(interviewSyncs)
    .where(
      sql`${interviewSyncs.interviewId} = ${interviewId}
        and ${interviewSyncs.provider} in ('zoom', 'microsoft_teams')
        and ${interviewSyncs.lastAttemptAt} >= ${since.toISOString()}::timestamptz`,
    )
    .limit(1);
  return Boolean(row);
}

async function emailQueued(
  kind: string,
  interview: { id: string; workspaceId: string; scheduledAt: Date },
  since?: Date,
) {
  const [row] = await db
    .select({ id: emailOutbox.id })
    .from(emailOutbox)
    .where(
      sql`${emailOutbox.workspaceId} = ${interview.workspaceId} and ${emailOutbox.kind} = ${kind}
        and ${emailOutbox.payload}->>'interviewId' = ${interview.id}
        and ${emailOutbox.payload}->>'scheduledAt' = ${interview.scheduledAt.toISOString()}
        ${since ? sql`and ${emailOutbox.createdAt} >= ${since.toISOString()}::timestamptz` : sql``}`,
    )
    .limit(1);
  return Boolean(row);
}

export const linkReadyDedupeKey = (interviewId: string) => `interview:${interviewId}:link-ready`;

/**
 * "Your link is ready": the confirmation left without a video link and a
 * provider made one afterwards. A link the team typed goes out with their own
 * change, or not at all.
 */
export async function sendLinkReadyEmails(options: TickOptions = {}): Promise<number> {
  if (isDemoMode()) return 0;
  const now = options.now ?? new Date();
  const spent = deadline(options);
  const rows = (await db.execute(sql`
    select "invitation_id" from (
      select inv."id" as "invitation_id", i."scheduled_at",
        row_number() over (partition by i."workspace_id" order by i."scheduled_at") as "turn"
      from "interviews" i
      join "interview_invitations" inv on inv."interview_id" = i."id"
      where i."source" = 'self_booked' and i."status" = 'scheduled' and i."mode" = 'video'
        and i."meet_link" is not null and i."scheduled_at" > ${now.toISOString()}::timestamptz
        ${options.only ? sql`and i."workspace_id" = ${options.only.workspaceId}` : sql``}
        -- Made by a provider: its meeting, or a Google Meet address.
        and (
          coalesce(i."zoom_meeting_id", i."teams_meeting_id", i."jitsi_room") is not null
          or i."meet_link" like 'https://meet.google.com/%'
        )
        and exists (
          select 1 from "email_outbox" o
          where o."workspace_id" = i."workspace_id"
            -- The key range of interviewInviteKeyRange, widened to every change email.
            and o."dedupe_key" >= 'interview:' || i."id"::text || ':interview.'
            and o."dedupe_key" < 'interview:' || i."id"::text || ':interviex'
            and o."kind" = 'interview.scheduled' and o."status" = 'sent'
            and coalesce(o."payload"->>'location', '') !~* '^https?://'
        )
        and not exists (
          select 1 from "email_outbox" o
          where o."workspace_id" = i."workspace_id"
            and o."dedupe_key" >= 'interview:' || i."id"::text || ':interview.'
            and o."dedupe_key" < 'interview:' || i."id"::text || ':interviex'
            and o."payload"->>'location' = i."meet_link"
        )
        and not exists (
          select 1 from "email_outbox" o
          where o."workspace_id" = i."workspace_id"
            and o."dedupe_key" = 'interview:' || i."id"::text || ':link-ready'
        )
    ) due
    order by "turn", "scheduled_at"
    limit ${options.limit ?? TICK_BATCH}
  `)) as unknown as Array<{ invitation_id: string }>;

  let queued = 0;
  for (const row of rows) {
    if (spent()) break;
    try {
      const context = await loadInvitationContext(row.invitation_id);
      if (!context?.interview || candidateInvitationState(context, now) !== "booked") continue;
      const sent = await queueLinkEmail({
        workspaceId: context.invitation.workspaceId,
        interviewId: context.interview.id,
        dedupeKey: linkReadyDedupeKey(context.interview.id),
      });
      if (!sent) continue;
      queued += 1;
    } catch (error) {
      log.error({ error, invitationId: row.invitation_id }, "link ready email failed");
    }
  }
  return queued;
}

/**
 * The retry ledger gave up on a self-booked interview's meeting or calendar
 * event. Its interviewers and the sender are told, once per provider.
 */
export async function notifyAbandonedSyncs(options: TickOptions = {}): Promise<number> {
  const now = options.now ?? new Date();
  const rows = (await db.execute(sql`
    select s."provider", i."id" as "interview_id", i."workspace_id", inv."id" as "invitation_id"
    from "interview_syncs" s
    join "interviews" i on i."id" = s."interview_id"
    join "interview_invitations" inv on inv."interview_id" = i."id"
    where s."status" = 'abandoned' and s."operation" = 'upsert'
      and s."updated_at" > ${new Date(now.getTime() - 24 * 3_600_000).toISOString()}::timestamptz
      and i."source" = 'self_booked' and i."status" = 'scheduled' and i."scheduled_at" > ${now.toISOString()}::timestamptz
      ${options.only ? sql`and i."workspace_id" = ${options.only.workspaceId}` : sql``}
      and not exists (
        select 1 from "notifications" n
        where n."workspace_id" = i."workspace_id"
          and n."dedupe_key" = 'interview:' || i."id"::text || ':sync-failed:' || s."provider"
      )
    order by s."updated_at"
    limit ${options.limit ?? TICK_BATCH}
  `)) as unknown as Array<{ provider: string; interview_id: string; invitation_id: string }>;

  let told = 0;
  for (const row of rows) {
    try {
      const context = await loadInvitationContext(row.invitation_id);
      if (!context) continue;
      const { invitation } = context;
      const people = await db
        .select({ userId: interviewParticipants.userId })
        .from(interviewParticipants)
        .where(eq(interviewParticipants.interviewId, row.interview_id));
      await notifyEffectsFailed({
        workspaceId: invitation.workspaceId,
        invitationId: invitation.id,
        applicationId: invitation.applicationId,
        candidateId: invitation.candidateId,
        candidateName: `${context.candidate.firstName} ${context.candidate.lastName}`.trim(),
        jobTitle: context.job.title,
        createdById: invitation.createdById,
        interviewId: row.interview_id,
        interviewerIds: people.map((person) => person.userId),
        what: row.provider,
      });
      told += 1;
    } catch (error) {
      log.error({ error, interviewId: row.interview_id }, "abandoned sync notice failed");
    }
  }
  return told;
}
