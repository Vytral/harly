import "server-only";

import { and, asc, eq, gt, inArray, ne, sql } from "drizzle-orm";

import { applications, db, interviews } from "@harly/db";

import { pendingRejectionNotices } from "@/features/portal/rejection-visibility";
import { revokeInvitationsOfClosedApplications } from "@/features/scheduling/closed";
import { createLogger } from "@/lib/logger";

import { closeInterview } from "./lifecycle";

const log = createLogger("interviews");

/**
 * An interview starting sooner than this after the candidate hears of the
 * rejection is cancelled with the decision: they could already be on their way.
 */
const NOTICE_LEAD_MS = 60 * 60_000;
/** Lets the rejection email go out before the cancellation email. */
const EMAIL_GRACE = sql`interval '5 minutes'`;
const SWEEP_LIMIT = 50;

/**
 * Cancel the upcoming interviews of applications that were just rejected,
 * withdrawn or hired (their open booking links are revoked too), the way a recruiter would: the candidate and interviewers
 * are told, and calendar events and video meetings are removed. Interviews whose
 * time has passed are left for the team to mark as completed or no-show.
 *
 * A rejection whose email is delayed must not be given away by its interviews.
 * They stay as they are until the candidate has been told, and
 * `cancelInterviewsAfterRejectionNotice` cancels them then. Only one that starts
 * before that is cancelled now, so nobody turns up for it.
 *
 * Runs after the decision has committed and never throws. An application that
 * was reopened in the meantime keeps its interviews.
 */
export async function cancelInterviewsOfClosedApplications(input: {
  workspaceId: string;
  actorUserId: string | null;
  applicationIds: readonly string[];
  database?: typeof db;
  now?: Date;
}): Promise<void> {
  if (input.applicationIds.length === 0) return;
  const database = input.database ?? db;
  const now = input.now ?? new Date();
  try {
    await revokeInvitationsOfClosedApplications({
      workspaceId: input.workspaceId,
      applicationIds: input.applicationIds,
      database,
      now,
    });
  } catch (error) {
    log.error({ error }, "could not revoke the booking links of closed applications");
  }
  try {
    const upcoming = await database
      .select({
        id: interviews.id,
        applicationId: interviews.applicationId,
        scheduledAt: interviews.scheduledAt,
      })
      .from(interviews)
      .innerJoin(applications, eq(applications.id, interviews.applicationId))
      .where(
        and(
          eq(interviews.workspaceId, input.workspaceId),
          inArray(interviews.applicationId, [...input.applicationIds]),
          eq(interviews.status, "scheduled"),
          gt(interviews.scheduledAt, now),
          ne(applications.status, "active"),
        ),
      )
      .orderBy(asc(interviews.scheduledAt));
    const notices = await pendingRejectionNotices(
      input.workspaceId,
      [...new Set(upcoming.map((interview) => interview.applicationId))],
      now,
    );
    for (const { id, applicationId, scheduledAt } of upcoming) {
      const noticeAt = notices.get(applicationId);
      if (noticeAt && scheduledAt.getTime() >= noticeAt.getTime() + NOTICE_LEAD_MS) continue;
      try {
        await closeInterview(
          {
            workspaceId: input.workspaceId,
            actorUserId: input.actorUserId,
            via: "system",
            database,
          },
          id,
          "canceled",
        );
      } catch (error) {
        log.error({ error, interviewId: id }, "could not cancel the interview of a closed application");
      }
    }
  } catch (error) {
    log.error({ error }, "could not look up the interviews of closed applications");
  }
}

/**
 * Cancel the interviews a delayed rejection left standing, once the candidate
 * has been told: when its email was sent, or shortly after it was due (a failed
 * or cancelled email must not leave the interview on). Run by cron. It only
 * looks at rejections that were delayed, so it never touches interviews of
 * applications closed before this existed.
 */
export async function cancelInterviewsAfterRejectionNotice(
  database: typeof db = db,
  only?: { workspaceId: string },
): Promise<number> {
  const due = (await database.execute(sql`
    select distinct a."workspace_id", a."id" as "application_id"
    from (
      select "workspace_id", "application_id" from "interviews"
      where "status" = 'scheduled' and "scheduled_at" > now()
      union
      select "workspace_id", "application_id" from "interview_invitations" where "status" = 'open'
    ) i
    join "applications" a on a."id" = i."application_id" and a."workspace_id" = i."workspace_id"
    join lateral (
      select e."metadata" from "activity_events" e
      where e."workspace_id" = a."workspace_id" and e."entity_type" = 'application'
        and e."entity_id" = a."id" and e."type" = 'application.rejected'
      order by e."created_at" desc
      limit 1
    ) rejection on rejection."metadata"->>'candidateNoticeAt' is not null
    left join "email_outbox" o
      on o."workspace_id" = a."workspace_id"
      and o."dedupe_key" = 'pipeline:' || (rejection."metadata"->>'emailEventId')
    where a."status" = 'rejected'
      ${only ? sql`and a."workspace_id" = ${only.workspaceId}` : sql``}
      and (
        o."status" = 'sent'
        or (rejection."metadata"->>'candidateNoticeAt')::timestamptz <= now() - ${EMAIL_GRACE}
      )
    limit ${SWEEP_LIMIT}
  `)) as unknown as Array<{ workspace_id: string; application_id: string }>;

  const byWorkspace = Map.groupBy(due, (row) => row.workspace_id);
  for (const [workspaceId, rows] of byWorkspace) {
    await cancelInterviewsOfClosedApplications({
      workspaceId,
      actorUserId: null,
      applicationIds: rows.map((row) => row.application_id),
      database,
    });
  }
  return due.length;
}
