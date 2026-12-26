import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import { applications, candidatePortalNotifications, db } from "@harly/db";

/**
 * A rejection whose email is held back is not shown to the candidate before
 * that email: recruiters see it at once, the portal keeps the application as it
 * was until then.
 *
 * Nothing new is stored on the application. The transition writes when the
 * candidate is due to hear (`candidateNoticeAt`) and which queued email tells
 * them (`emailEventId`) on the `application.rejected` activity entry, in the
 * same transaction as the rejection; the state of that email comes from the
 * outbox. So the candidate sees the rejection once the email is sent or its time
 * has come (a delivery problem does not hide it further), and not at all when
 * the email was cancelled before that. Cancelling a failed email later changes
 * nothing: the candidate has seen the rejection by then. A rejection without a
 * held email is visible at once.
 */

/** Outbox dedupe key of a pipeline email (`sendPipelineEmails`). */
const pipelineDedupeKey = (metadata: ReturnType<typeof sql>) =>
  sql`'pipeline:' || (${metadata}->>'emailEventId')`;

type PortalApplicationState = {
  id: string;
  status: string;
  currentStageId: string | null;
  appliedAt: Date;
  updatedAt: Date;
};

type NoticeRow = {
  application_id: string;
  held: boolean;
  decided_at: Date | string;
  stage_changed: boolean;
  from_stage_id: string | null;
  last_change_at: Date | string | null;
  notice_at: Date | string;
};

/** The delayed email of each rejected application, if its rejection had one. */
async function rejectionNotices(
  workspaceId: string,
  applicationIds: readonly string[],
): Promise<Map<string, NoticeRow>> {
  if (applicationIds.length === 0) return new Map();
  const notices = (await db.execute(sql`
    select e."entity_id" as "application_id",
      case
        when o."status" = 'sent' then false
        when o."status" = 'cancelled'
          then o."updated_at" < (e."metadata"->>'candidateNoticeAt')::timestamptz
        else (e."metadata"->>'candidateNoticeAt')::timestamptz > now()
      end as "held",
      e."created_at" as "decided_at",
      h."id" is not null as "stage_changed",
      h."from_stage_id" as "from_stage_id",
      (
        select max(earlier."created_at") from "application_stage_history" earlier
        where earlier."application_id" = e."entity_id"
          and earlier."id" is distinct from h."id"
          and earlier."created_at" <= e."created_at"
      ) as "last_change_at",
      coalesce(o."sent_at", (e."metadata"->>'candidateNoticeAt')::timestamptz) as "notice_at"
    from (
      select distinct on (a."entity_id") a.*
      from "activity_events" a
      where a."workspace_id" = ${workspaceId}
        and a."entity_type" = 'application'
        and a."type" = 'application.rejected'
        and a."entity_id" in (${sql.join(applicationIds.map((id) => sql`${id}::uuid`), sql`, `)})
      order by a."entity_id", a."created_at" desc
    ) e
    left join "email_outbox" o
      on o."workspace_id" = e."workspace_id"
      and o."dedupe_key" = ${pipelineDedupeKey(sql`e."metadata"`)}
    left join "application_stage_history" h
      on h."application_id" = e."entity_id"
      and h."id"::text = e."metadata"->>'emailEventId'
    where e."metadata"->>'candidateNoticeAt' is not null
  `)) as unknown as NoticeRow[];
  return new Map(notices.map((notice) => [notice.application_id, notice]));
}

/**
 * The applications as the candidate may see them. Pass every portal read of an
 * application's status, stage or last update through this.
 */
export async function asCandidateSees<T extends PortalApplicationState>(
  workspaceId: string,
  rows: readonly T[],
): Promise<T[]> {
  const byApplication = await rejectionNotices(
    workspaceId,
    rows.filter((row) => row.status === "rejected").map((row) => row.id),
  );
  if (byApplication.size === 0) return [...rows];

  return rows.map((row) => {
    const notice = byApplication.get(row.id);
    if (!notice || row.status !== "rejected") return row;
    if (!notice.held) {
      // Not the earlier moment of the decision: that would tell them it was held.
      const noticeAt = new Date(notice.notice_at);
      return noticeAt > row.updatedAt ? { ...row, updatedAt: noticeAt } : row;
    }
    return {
      ...row,
      status: "active",
      currentStageId: notice.stage_changed ? notice.from_stage_id : row.currentStageId,
      updatedAt: notice.last_change_at ? new Date(notice.last_change_at) : row.appliedAt,
    };
  });
}

/**
 * The cancellation is dated by the app and the decision by PostgreSQL, whose
 * clocks can differ. Within this margin a cancellation counts as caused by the
 * rejection: showing it late is harmless, showing it early gives it away.
 */
const CLOCK_SKEW_MS = 5 * 60_000;

/**
 * When each cancelled interview may be shown as cancelled, or null while it may
 * not. Rejecting cancels the upcoming interviews at once, so a cancellation made
 * since the decision follows the rejection's own email: left out while that
 * email is held back, and dated by it afterwards.
 *
 * Read the interviews before calling this, so that a rejection that cancelled
 * one of them is always found.
 */
export async function cancellationDatesForCandidate(
  workspaceId: string,
  cancellations: ReadonlyArray<{ applicationId: string; canceledAt: Date }>,
): Promise<Array<Date | null>> {
  if (cancellations.length === 0) return [];
  const rejected = await db
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        eq(applications.status, "rejected"),
        inArray(applications.id, [...new Set(cancellations.map((row) => row.applicationId))]),
      ),
    );
  const notices = await rejectionNotices(workspaceId, rejected.map((row) => row.id));
  return cancellations.map(({ applicationId, canceledAt }) => {
    const notice = notices.get(applicationId);
    if (!notice) return canceledAt;
    const decidedAt = new Date(notice.decided_at).getTime();
    if (canceledAt.getTime() < decidedAt - CLOCK_SKEW_MS) return canceledAt;
    if (notice.held) return null;
    const noticeAt = new Date(notice.notice_at);
    return noticeAt > canceledAt ? noticeAt : canceledAt;
  });
}

/**
 * Condition for the portal notifications a candidate may see, count, mark or
 * clear. The notification of a held rejection is dated when it is due.
 */
export function portalNotificationIsVisible() {
  const { createdAt, metadata, workspaceId } = candidatePortalNotifications;
  return sql`(${createdAt} <= now() and not exists (
    select 1 from "email_outbox" o
    where o."workspace_id" = ${workspaceId}
      and o."status" = 'cancelled'
      and o."updated_at" < ${createdAt}
      and o."dedupe_key" = ${pipelineDedupeKey(sql`${metadata}`)}
  ))`;
}
