import "server-only";

import { sql } from "drizzle-orm";

import { candidatePortalNotifications, db } from "@harly/db";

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
  updatedAt: Date;
};

type NoticeRow = {
  application_id: string;
  held: boolean;
  stage_changed: boolean;
  from_stage_id: string | null;
  previous_updated_at: Date | string;
  notice_at: Date | string;
  email_status: string | null;
  application_status: string;
};

/** The delayed email of each rejected application, if its rejection had one. */
export async function rejectionNotices(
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
      h."id" is not null as "stage_changed",
      h."from_stage_id" as "from_stage_id",
      (e."metadata"->>'previousUpdatedAt')::timestamptz as "previous_updated_at",
      coalesce(o."sent_at", (e."metadata"->>'candidateNoticeAt')::timestamptz) as "notice_at",
      o."status" as "email_status",
      app."status" as "application_status"
    from (
      select distinct on (a."entity_id") a.*
      from "activity_events" a
      where a."workspace_id" = ${workspaceId}
        and a."entity_type" = 'application'
        and a."type" = 'application.rejected'
        and a."entity_id" in (${sql.join(applicationIds.map((id) => sql`${id}::uuid`), sql`, `)})
      order by a."entity_id", a."created_at" desc
    ) e
    join "applications" app
      on app."workspace_id" = e."workspace_id"
      and app."id" = e."entity_id"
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
 * Whether the candidate has been told of a rejection emailed with a delay, the
 * one rule for everything that waits for the news. `never`: its email was
 * cancelled before it was due, so the portal never shows the rejection either.
 * A failed delivery counts as told once its time has come.
 */
export function rejectionTold(
  notice: Pick<NoticeRow, "held" | "email_status">,
): "told" | "waiting" | "never" {
  if (!notice.held) return "told";
  return notice.email_status === "cancelled" ? "never" : "waiting";
}

// Never exists at runtime. A private member is dropped by object spread, so a
// copy with a replaced status or stage is no longer marked either.
declare class CandidateVisibleMark {
  private readonly maskedForCandidate: true;
}

/**
 * A row that went through `asCandidateSees`. Candidate facing sections accept
 * only this type, so passing a raw row (which may hold a rejection the candidate
 * has not been told about) does not compile. Only `asCandidateSees` creates it:
 * do not cast to it anywhere else.
 */
export type CandidateVisible<T> = T & CandidateVisibleMark;

/**
 * The applications as the candidate may see them. Pass every portal read of an
 * application's status, stage or last update through this.
 */
export async function asCandidateSees<T extends PortalApplicationState>(
  workspaceId: string,
  rows: readonly T[],
): Promise<CandidateVisible<T>[]> {
  const byApplication = await rejectionNotices(
    workspaceId,
    rows.filter((row) => row.status === "rejected").map((row) => row.id),
  );
  if (byApplication.size === 0) return [...rows] as CandidateVisible<T>[];

  return rows.map((row): T => {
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
      updatedAt: new Date(notice.previous_updated_at),
    };
  }) as CandidateVisible<T>[];
}

/**
 * For rejections the candidate has not heard about yet, when they will. Unlike
 * the portal, which never shows a rejection whose email was cancelled, this ends
 * at the due time either way: what waits for the notice must not wait forever.
 */
export async function pendingRejectionNotices(
  workspaceId: string,
  applicationIds: readonly string[],
  now: Date = new Date(),
): Promise<Map<string, Date>> {
  const pending = new Map<string, Date>();
  for (const [applicationId, notice] of await rejectionNotices(workspaceId, applicationIds)) {
    const dueAt = new Date(notice.notice_at);
    if (rejectionTold(notice) !== "told" && dueAt > now) pending.set(applicationId, dueAt);
  }
  return pending;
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
