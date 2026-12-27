import "server-only";

import { sql } from "drizzle-orm";

import { candidatePortalNotifications, db } from "@harly/db";

import { candidateApplicationDates } from "./candidate-dates";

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
 *
 * The one thing that moves it afterwards is the recruiter archiving the step the
 * candidate is still shown (`moveHeldRejections`).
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

/** The shared connection, or the transaction of a change in progress. */
type Executor = Pick<typeof db, "execute">;

/** The delayed email of each rejected application, if its rejection had one. */
export async function rejectionNotices(
  workspaceId: string,
  applicationIds: readonly string[],
  executor: Executor = db,
): Promise<Map<string, NoticeRow>> {
  if (applicationIds.length === 0) return new Map();
  const notices = (await executor.execute(sql`
    select e."entity_id" as "application_id",
      case
        when o."status" = 'sent' then false
        when o."status" = 'cancelled'
          then o."updated_at" < (e."metadata"->>'candidateNoticeAt')::timestamptz
        else (e."metadata"->>'candidateNoticeAt')::timestamptz > now()
      end as "held",
      h."id" is not null as "stage_changed",
      coalesce((e."metadata"->>'candidateStageId')::uuid, h."from_stage_id") as "from_stage_id",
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
 * The dates noted on rejections undone before the candidate heard of them. The
 * portal no longer reads them; they are still written for an earlier version
 * after a rollback.
 */
async function datesBeforeUndoneRejections(
  workspaceId: string,
  rows: readonly PortalApplicationState[],
  executor: Executor = db,
): Promise<Map<string, Date>> {
  if (rows.length === 0) return new Map();
  const undone = (await executor.execute(sql`
    select "entity_id" as "application_id",
      "metadata"->>'undoneAt' as "undone_at",
      "metadata"->>'candidateUpdatedAt' as "candidate_updated_at"
    from "activity_events"
    where "workspace_id" = ${workspaceId}
      and "entity_type" = 'application'
      and "type" = 'application.reactivated'
      and "entity_id" in (${sql.join(rows.map((row) => sql`${row.id}::uuid`), sql`, `)})
      and "metadata"->>'undoneAt' is not null
  `)) as unknown as Array<{ application_id: string; undone_at: string; candidate_updated_at: string }>;
  const updatedAt = new Map(rows.map((row) => [row.id, row.updatedAt.getTime()]));
  return new Map(
    undone
      .filter((entry) => updatedAt.get(entry.application_id) === Date.parse(entry.undone_at))
      .map((entry) => [entry.application_id, new Date(entry.candidate_updated_at)]),
  );
}

/** The application's "last update" as the candidate currently sees it, before a change to it. */
export async function updatedAtTheCandidateSees(
  workspaceId: string,
  application: PortalApplicationState,
  executor: Executor,
): Promise<Date> {
  const dates = await datesBeforeUndoneRejections(workspaceId, [application], executor);
  return dates.get(application.id) ?? application.updatedAt;
}

/**
 * To note on the reactivation that undoes a rejection, when the candidate has
 * not heard of it and the application returns to the stage it was in: the date
 * to keep showing them. Null otherwise.
 */
export async function dateToRestoreOnUndo(
  workspaceId: string,
  application: PortalApplicationState,
  toStageId: string | null,
  executor: Executor,
): Promise<Date | null> {
  const notice = (await rejectionNotices(workspaceId, [application.id], executor)).get(application.id);
  if (!notice?.held) return null;
  const stageBefore = notice.stage_changed ? notice.from_stage_id : application.currentStageId;
  return stageBefore === toStageId ? new Date(notice.previous_updated_at) : null;
}

/**
 * The applications as the candidate may see them. Pass every portal read of an
 * application's status, stage or last update through this. `updatedAt` comes
 * back as the last thing they can see, never the stored column.
 */
export async function asCandidateSees<T extends PortalApplicationState>(
  workspaceId: string,
  rows: readonly T[],
): Promise<CandidateVisible<T>[]> {
  const byApplication = await rejectionNotices(
    workspaceId,
    rows.filter((row) => row.status === "rejected").map((row) => row.id),
  );
  const noticeAt = new Map<string, Date>();
  const masked = rows.map((row): T => {
    const notice = byApplication.get(row.id);
    if (!notice || row.status !== "rejected") return row;
    if (!notice.held) {
      // Not the earlier moment of the decision: that would tell them it was held.
      noticeAt.set(row.id, new Date(notice.notice_at));
      return row;
    }
    return {
      ...row,
      status: "active",
      currentStageId: notice.stage_changed ? notice.from_stage_id : row.currentStageId,
    };
  });
  const dates = await candidateApplicationDates(workspaceId, masked, noticeAt);
  return masked.map((row) => ({
    ...row,
    updatedAt: dates.get(row.id)?.lastUpdateAt ?? row.updatedAt,
  })) as CandidateVisible<T>[];
}

/**
 * When the status the candidate sees began, for rows that came through
 * `asCandidateSees`.
 */
export async function statusChangedAtTheCandidateSees(
  workspaceId: string,
  rows: ReadonlyArray<CandidateVisible<{ id: string; status: string }>>,
): Promise<Map<string, Date>> {
  const byApplication = await rejectionNotices(
    workspaceId,
    rows.filter((row) => row.status === "rejected").map((row) => row.id),
  );
  const noticeAt = new Map([...byApplication].map(([id, notice]) => [id, new Date(notice.notice_at)]));
  const dates = await candidateApplicationDates(workspaceId, rows, noticeAt);
  return new Map([...dates].map(([id, date]) => [id, date.statusChangedAt]));
}

/**
 * The rejected applications the candidate still sees as before. Anything sent to
 * them must treat these as still active.
 */
export async function rejectionsHeldFromCandidate(
  workspaceId: string,
  applicationIds: readonly string[],
): Promise<Set<string>> {
  const notices = await rejectionNotices(workspaceId, applicationIds);
  return new Set(
    [...notices.values()]
      .filter((notice) => notice.held && notice.application_status === "rejected")
      .map((notice) => notice.application_id),
  );
}

/**
 * By stage, the held rejections of a job whose candidate is still shown that
 * stage, although the application left it for its rejected stage: nothing that
 * looks at the stage's applications finds them.
 */
export async function heldRejectionsByShownStage(
  input: { workspaceId: string; jobId: string },
  executor: Executor = db,
): Promise<Map<string, string[]>> {
  const rejected = (await executor.execute(sql`
    select app."id" from "applications" app
    where app."workspace_id" = ${input.workspaceId}
      and app."job_id" = ${input.jobId}
      and app."status" = 'rejected'
      and exists (
        select 1 from "activity_events" a
        where a."workspace_id" = app."workspace_id"
          and a."entity_type" = 'application'
          and a."entity_id" = app."id"
          and a."type" = 'application.rejected'
          and a."metadata"->>'candidateNoticeAt' is not null
      )
  `)) as unknown as Array<{ id: string }>;
  const byStage = new Map<string, string[]>();
  const notices = await rejectionNotices(input.workspaceId, rejected.map((row) => row.id), executor);
  for (const notice of notices.values()) {
    if (!notice.held || !notice.stage_changed || !notice.from_stage_id) continue;
    byStage.set(notice.from_stage_id, [...(byStage.get(notice.from_stage_id) ?? []), notice.application_id]);
  }
  return byStage;
}

/**
 * The step a held rejection still shows was merged into another: show what an
 * application that was moved along shows, the new step, entered now. Call it in
 * the transaction of the merge, whose `now()` the moved applications share.
 */
export async function moveHeldRejections(
  input: { workspaceId: string; applicationIds: readonly string[]; toStageId: string },
  executor: Executor,
): Promise<void> {
  if (input.applicationIds.length === 0) return;
  await executor.execute(sql`
    update "activity_events" set "metadata" = "metadata" || jsonb_build_object(
      'candidateStageId', ${input.toStageId}::text,
      'previousUpdatedAt', now()
    )
    where "id" in (
      select distinct on (a."entity_id") a."id"
      from "activity_events" a
      where a."workspace_id" = ${input.workspaceId}
        and a."entity_type" = 'application'
        and a."type" = 'application.rejected'
        and a."entity_id" in (${sql.join(input.applicationIds.map((id) => sql`${id}::uuid`), sql`, `)})
      order by a."entity_id", a."created_at" desc
    )
  `);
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
  executor: Executor = db,
): Promise<Map<string, Date>> {
  const pending = new Map<string, Date>();
  for (const [applicationId, notice] of await rejectionNotices(workspaceId, applicationIds, executor)) {
    const dueAt = new Date(notice.notice_at);
    // Undone or withdrawn since: there is no rejection left to wait for.
    if (notice.application_status !== "rejected") continue;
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
