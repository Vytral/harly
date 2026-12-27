import "server-only";

import { sql, type SQL } from "drizzle-orm";

import { applications, candidates, jobs, jobStages, stageIsKindSql, STAGE_KINDS, type StageKind } from "@harly/db";

import { DEFAULT_STAGE_SLA_DAYS } from "@/features/pipeline/sla";

import { parseThreshold, thresholdSeconds, type Threshold, type TriggerSchedule } from "./config";

/**
 * What is due, per time trigger. Each source reads one indexed date range and
 * yields `record_id`, `application_id`, `base` (the date the moment hangs on,
 * which names the occurrence) and `due`.
 *
 * A moment that had already passed when its record reached Harly is not "due":
 * an imported application does not count as five days idle on arrival.
 */

export type DueRow = {
  recordId: string;
  applicationId: string;
  candidateId: string;
  jobId: string;
  /** Names the occurrence: the same date gives the same string. */
  occurrence: string;
  due: Date;
};

export type DueQuery = {
  workspaceId: string;
  trigger: string;
  schedule: TriggerSchedule;
  filter: Readonly<Record<string, unknown>>;
  /** Only moments after this; null for no lower bound. */
  from: Date | null;
  /** Only moments up to this. */
  until: Date;
  /** The real present: something announced beforehand must still be ahead. */
  now: Date;
  recordId?: string;
  /** A time limit edited on a stage does not make older stays due at once. */
  guardStageEdit?: boolean;
  /** Extra `and ...` predicates over `s`, `applications` and `jobs`. */
  where?: SQL;
};

type Range = {
  workspaceId: string;
  threshold: Threshold;
  seconds: number;
  from: Date;
  until: Date;
  now: Date;
  recordId?: string;
  guardStageEdit?: boolean;
};

const at = (date: Date) => sql`${date.toISOString()}::timestamptz`;
const back = (date: Date, seconds: number) => at(new Date(Math.max(0, date.getTime() - seconds * 1000)));
const ahead = (date: Date, seconds: number) => at(new Date(date.getTime() + seconds * 1000));
const plus = (column: SQL, seconds: number) => sql`${column} + make_interval(secs => ${seconds}::int)`;
const only = (column: SQL, recordId: string | undefined) =>
  recordId ? sql`and ${column} = ${recordId}::uuid` : sql``;

/** No later stage move exists: `h` is the current stay. */
const latestStay = sql`not exists (select 1 from application_stage_history l where l.application_id = h.application_id and (l.created_at, l.id) > (h.created_at, h.id))`;

function stageIdle(range: Range): SQL {
  const { workspaceId, from, until, recordId } = range;
  if (range.threshold.kind === "stageLimit") {
    const days = sql`make_interval(hours => v.days * 24)`;
    const edited = range.guardStageEdit ? sql`and h.created_at + ${days} > st.updated_at` : sql``;
    return sql`
      select h.application_id as record_id, h.application_id, h.created_at as base, h.created_at + ${days} as due
      from (select distinct coalesce(sla_days, ${DEFAULT_STAGE_SLA_DAYS}::int) as days from job_stages where workspace_id = ${workspaceId}) v
      join application_stage_history h on h.workspace_id = ${workspaceId}
        and h.created_at > ${at(from)} - ${days} and h.created_at <= ${at(until)} - ${days}
      join applications a on a.id = h.application_id
      join job_stages st on st.id = a.current_stage_id and coalesce(st.sla_days, ${DEFAULT_STAGE_SLA_DAYS}::int) = v.days
      where ${latestStay} ${only(sql`h.application_id`, recordId)} ${edited}`;
  }
  const { seconds } = range;
  const lower = back(from, seconds);
  const upper = back(until, seconds);
  // An application that never moved entered its stage when it was created;
  // `updated_at` is never older than that, and is indexed.
  return sql`
    select h.application_id as record_id, h.application_id, h.created_at as base, ${plus(sql`h.created_at`, seconds)} as due
    from application_stage_history h
    where h.workspace_id = ${workspaceId} and h.created_at > ${lower} and h.created_at <= ${upper}
      and ${latestStay} ${only(sql`h.application_id`, recordId)}
    union all
    select x.id, x.id, x.created_at, ${plus(sql`x.created_at`, seconds)}
    from applications x
    where x.workspace_id = ${workspaceId} and x.updated_at > ${lower}
      and x.created_at > ${lower} and x.created_at <= ${upper} ${only(sql`x.id`, recordId)}
      and not exists (select 1 from application_stage_history l where l.application_id = x.id)`;
}

const SOURCES: Record<string, (range: Range) => SQL> = {
  "application.stage_idle": stageIdle,

  "application.age_reached": ({ workspaceId, seconds, from, until, recordId }) => sql`
    select x.id as record_id, x.id as application_id, x.applied_at as base, ${plus(sql`x.applied_at`, seconds)} as due
    from applications x
    where x.workspace_id = ${workspaceId} and x.applied_at > ${back(from, seconds)} and x.applied_at <= ${back(until, seconds)}
      and ${plus(sql`x.applied_at`, seconds)} > x.created_at ${only(sql`x.id`, recordId)}`,

  // Booked closer than the notice asked for: due when it is booked.
  "interview.starting_soon": ({ workspaceId, seconds, until, now, recordId }) => sql`
    select i.id as record_id, i.application_id, i.scheduled_at as base,
      greatest(i.scheduled_at - make_interval(secs => ${seconds}::int), i.created_at) as due
    from interviews i
    where i.workspace_id = ${workspaceId} and i.status = 'scheduled'
      and i.scheduled_at > ${at(now)} and i.scheduled_at <= ${ahead(until, seconds)} ${only(sql`i.id`, recordId)}`,

  "interview.time_passed": ({ workspaceId, seconds, from, until, recordId }) => {
    const end = sql`i.scheduled_at + make_interval(mins => i.duration_mins)`;
    return sql`
      select i.id as record_id, i.application_id, ${end} as base, ${plus(end, seconds)} as due
      from interviews i
      where i.workspace_id = ${workspaceId} and i.status in ('scheduled', 'completed')
        and i.scheduled_at > ${back(from, seconds + 86_400)} and i.scheduled_at <= ${back(until, seconds)}
        and ${plus(end, seconds)} > i.created_at ${only(sql`i.id`, recordId)}`;
  },

  "interview.feedback_overdue": ({ workspaceId, seconds, from, until, recordId }) => sql`
    select r.id as record_id, coalesce(r.application_id, i.application_id) as application_id, r.due_at as base,
      ${plus(sql`r.due_at`, seconds)} as due
    from interview_feedback_requests r
    left join interviews i on i.id = r.interview_id
    where r.workspace_id = ${workspaceId} and r.status = 'pending'
      and r.due_at > ${back(from, seconds)} and r.due_at <= ${back(until, seconds)}
      and (i.id is null or i.status in ('scheduled', 'completed'))
      and ${plus(sql`r.due_at`, seconds)} > r.created_at ${only(sql`r.id`, recordId)}`,

  "offer.expiring": ({ workspaceId, seconds, until, now, recordId }) => sql`
    select o.id as record_id, o.application_id, o.expires_at as base,
      greatest(o.expires_at - make_interval(secs => ${seconds}::int), coalesce(o.sent_at, o.created_at)) as due
    from offers o
    where o.workspace_id = ${workspaceId} and o.status = 'sent'
      and o.expires_at > ${at(now)} and o.expires_at <= ${ahead(until, seconds)} ${only(sql`o.id`, recordId)}`,

  "task.overdue": ({ workspaceId, seconds, from, until, recordId }) => sql`
    select t.id as record_id, t.application_id, t.due_date as base, ${plus(sql`t.due_date`, seconds)} as due
    from tasks t
    where t.workspace_id = ${workspaceId} and t.status in ('pending', 'in_progress') and t.deleted_at is null
      and t.application_id is not null
      and t.due_date > ${back(from, seconds)} and t.due_date <= ${back(until, seconds)}
      and ${plus(sql`t.due_date`, seconds)} > t.created_at ${only(sql`t.id`, recordId)}`,

  "document_request.overdue": ({ workspaceId, seconds, from, until, recordId }) => sql`
    select p.id as record_id, p.application_id, p.due_at as base, ${plus(sql`p.due_at`, seconds)} as due
    from document_request_packages p
    where p.workspace_id = ${workspaceId} and p.status = 'pending'
      and p.due_at > ${back(from, seconds)} and p.due_at <= ${back(until, seconds)}
      and ${plus(sql`p.due_at`, seconds)} > p.created_at ${only(sql`p.id`, recordId)}`,
};

export const TIME_TRIGGER_SOURCES: ReadonlySet<string> = new Set(Object.keys(SOURCES));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The job and stage the trigger is narrowed to. A value nobody can have matches nothing. */
function scopeSql(filter: Readonly<Record<string, unknown>>): SQL {
  const parts: SQL[] = [];
  const text = (key: string) => (typeof filter[key] === "string" ? (filter[key] as string) : "");
  for (const [key, column] of [
    ["jobId", sql`applications.job_id`],
    ["stageId", sql`applications.current_stage_id`],
  ] as const) {
    const value = text(key);
    if (value) parts.push(UUID.test(value) ? sql`and ${column} = ${value}::uuid` : sql`and false`);
  }
  const kind = text("stageKind");
  if (kind) {
    parts.push(
      (STAGE_KINDS as readonly string[]).includes(kind)
        ? sql`and exists (select 1 from ${jobStages} where ${jobStages.id} = applications.current_stage_id and ${stageIsKindSql(jobStages, kind as StageKind)})`
        : sql`and false`,
    );
  }
  return sql.join(parts, sql` `);
}

/**
 * People an import brought in without "start automations" stay quiet: what the
 * import itself set (the application date, the stage they landed in) starts no
 * time trigger. Once someone moves them, or books something, it counts as usual.
 */
function importSql(workspaceId: string, trigger: string): SQL {
  if (trigger !== "application.stage_idle" && trigger !== "application.age_reached") return sql``;
  // The landing stage shares the transaction, so the timestamp, of the application.
  const asImported = trigger === "application.stage_idle" ? sql`s.base <= applications.created_at and` : sql``;
  return sql`and not (${asImported} exists (
    select 1 from external_refs x
    left join import_runs ir on ir.id = x.run_id
    where x.workspace_id = ${workspaceId} and x.record_type = 'application' and x.record_id = applications.id
      and not coalesce(ir.trigger_automations, false)))`;
}

/** The relation `s` joined to the people and jobs a time trigger may act on. */
function liveRows(query: DueQuery): SQL | null {
  const source = SOURCES[query.trigger];
  const threshold = parseThreshold(query.filter.timeThreshold, query.schedule);
  if (!source || !threshold) return null;
  const from = query.from ?? new Date(0);
  const rows = source({
    workspaceId: query.workspaceId,
    threshold,
    seconds: threshold.kind === "after" ? thresholdSeconds(threshold.amount, threshold.unit) : 0,
    from,
    until: query.until,
    now: query.now,
    recordId: query.recordId,
    guardStageEdit: query.guardStageEdit,
  });
  // Rejected, hired and withdrawn applications, closed jobs, and erased, merged
  // or deleted people never match. A rejection still on hold counts as rejected.
  return sql`
    from (${rows}) s
    inner join ${applications} on ${applications.id} = s.application_id
      and ${applications.workspaceId} = ${query.workspaceId} and ${applications.status} = 'active'
    inner join ${jobs} on ${jobs.id} = ${applications.jobId}
      and ${jobs.status} = 'open' and ${jobs.deletedAt} is null
    inner join ${candidates} on ${candidates.id} = ${applications.candidateId}
      and ${candidates.deletedAt} is null and ${candidates.anonymizedAt} is null and ${candidates.mergedIntoId} is null
    where s.due > ${at(from)} and s.due <= ${at(query.until)} ${scopeSql(query.filter)}
      ${importSql(query.workspaceId, query.trigger)} ${query.where ?? sql``}`;
}

/** `'<record>:<date>'`, the part of a run's source event id that names the occurrence. */
export const occurrenceSql = sql`extract(epoch from s.base)::text`;

export function dueRowsSql(query: DueQuery, limit: number): SQL | null {
  const rows = liveRows(query);
  return (
    rows &&
    sql`select s.record_id, s.application_id, ${applications.candidateId} as candidate_id, ${applications.jobId} as job_id,
      ${occurrenceSql} as occurrence, s.due ${rows} order by s.due, s.record_id limit ${limit}`
  );
}

export function countRowsSql(query: DueQuery): SQL | null {
  const rows = liveRows(query);
  return rows && sql`select count(*)::int as total ${rows}`;
}

export function toDueRow(row: Record<string, unknown>): DueRow {
  return {
    recordId: String(row.record_id),
    applicationId: String(row.application_id),
    candidateId: String(row.candidate_id),
    jobId: String(row.job_id),
    occurrence: String(row.occurrence),
    due: new Date(row.due as string),
  };
}
