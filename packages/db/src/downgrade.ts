/**
 * The way back from this release to 0.6.x.
 *
 * `prepare` puts the database in a state the 0.6 code handles safely and writes
 * every change to `harly_rollback.journal`; `restore` undoes exactly that after
 * the upgrade back. Nothing here is a migration: the `harly_rollback` schema is
 * created on demand and dropped by `restore`, so the drizzle chain (and an old
 * image running `migrate`) never sees it.
 *
 * The constants below are what 0.6 understands and are frozen. Anything newer
 * that is not listed counts as incompatible, so a new action, operator or email
 * kind is held by default and nobody has to remember to register it.
 */
import type postgres from "postgres";

type Sql = postgres.Sql;
type Tx = postgres.TransactionSql;

export const DOWNGRADE_TARGET = "0.6";

const set = (values: string) => new Set(values.split(/\s+/).filter(Boolean));

const OLD_TRIGGERS = set(`
  application.created application.stage_changed application.status_changed application.hired
  application.rejected application.withdrawn offer.accepted offer.declined scorecard.submitted
  candidate.created candidate.updated interview.scheduled interview.rescheduled interview.completed
  interview.canceled task.completed job.published document.signature_sent
  document.signature_changed document.signature_voided evaluation.completed webhook.received`);

const OLD_DOMAIN_EVENTS = [
  ...OLD_TRIGGERS,
  ...set(`candidate.referred candidate.referral_deleted interview.no_show job.updated job.closed
    offer.created offer.sent offer.withdrawn offer.expired task.created task.updated task.deleted`),
];

const OLD_ACTIONS = set(`
  move_stage set_status add_note add_tag remove_tag request_documents generate_document
  send_document_for_signature send_email send_booking_link send_slack send_telegram send_discord
  send_in_app_alert schedule_interview reschedule_interview cancel_interview create_offer send_offer
  create_task erase_candidate_data http_request ai_score ai_summarize ai_decide`);

const OLD_NODES = set("trigger condition action delay approval wait end");
const OLD_DELAY_MODES = set("duration next_local");
const OLD_WAIT_KINDS = set("event document_package");
const OLD_OPERATORS = set(
  "eq ne gt gte lt lte in not_in includes starts_with ends_with contains is_set is_empty match_any regex",
);
const OLD_FIELDS = set(`
  ai.recommendation ai.score ai.summary application.currentStageId application.jobId
  application.source application.stageKind application.status application.id application.createdAt
  application.updatedAt candidate.email candidate.firstName candidate.headline candidate.lastName
  candidate.location candidate.tagLabels candidate.id candidate.createdAt candidate.updatedAt
  job.department job.employmentType job.experienceLevel job.location job.title job.workplaceType
  job.id job.createdAt job.updatedAt`);

export const OLD_EMAIL_KINDS = [
  ...set(`offer.extended offer.reminder offer.withdrawn application.received.candidate
    application.received.recruiter pipeline.stage pipeline.rejected interview.scheduled
    interview.rescheduled interview.canceled interview.reminder interview.interviewer
    native.signature.invitation native.signature.notice native.signature.otp report.scheduled
    automation.email candidate.bulk privacy.request.received`),
];

/** Health keys 0.6 can name; its dashboard breaks on any other that needs attention. */
const OLD_HEALTH_KEYS = set("zoom gcal outlook slack telegram jitsi docuseal ai");

/** How many reminders 0.6 sends for one feedback request before it stops. */
const OLD_FEEDBACK_REMINDERS = 3;

const OLD_SYNC_PROVIDERS = ["google_calendar", "zoom", "microsoft_teams", "jitsi"];

/** For the harness, which checks it against the old release itself. */
export const OLD_VOCABULARY = {
  triggers: [...OLD_TRIGGERS].sort(),
  actions: [...OLD_ACTIONS].sort(),
  operators: [...OLD_OPERATORS].sort(),
};

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What 0.6 lacks in an automation; `detail` is the identifier as stored. */
export type WorkflowProblem = { kind: keyof typeof PROBLEM; detail: string };

const PROBLEM = {
  trigger: (d: string) => `trigger ${d}`,
  reentryLimit: () => "re-entry limit",
  step: (d: string) => `step ${d}`,
  action: (d: string) => `action ${d}`,
  actionVersion: (d: string) => `action ${d} version`,
  waitMode: (d: string) => `wait mode ${d}`,
  waitKind: (d: string) => `wait kind ${d}`,
  waitEvent: (d: string) => `wait event ${d}`,
  operator: (d: string) => `operator ${d}`,
  field: (d: string) => `condition field ${d}`,
};

const problemOf = (kind: keyof typeof PROBLEM, detail: unknown = ""): WorkflowProblem => ({ kind, detail: String(detail) });

const plural = (n: unknown, one: string, other: string) => (Number(n) === 1 ? one : other);

/**
 * The English of every notice, for the CLI and logs. The web app translates the
 * code instead (features.updates.downgradeCard.notices); a test keeps both equal.
 */
export const DOWNGRADE_NOTICES = {
  automationPaused: (v) =>
    `Automation "${v.name}" is paused until you upgrade again (${PROBLEM[v.kind as keyof typeof PROBLEM](String(v.detail))}).`,
  importsCancelled: (v) =>
    `${v.count} unfinished ${plural(v.count, "import is", "imports are")} cancelled. After upgrading again, run ${plural(v.count, "it", "them")} again: nothing is added twice.`,
  receivedEmail: () => "0.6 cannot turn off the application confirmation email: new applicants will receive it again.",
  teamNotice: (v) =>
    `0.6 ignores the team rules of ${v.count} pipeline ${plural(v.count, "stage", "stages")}: nobody is told because of them. The rules are kept.`,
  teamSender: () => "0.6 sends candidate email under the member's name, not the team name.",
  preferences: () => "0.6 ignores personal notification preferences: team members may receive email they had turned off.",
  bookingLinks: (v) => `${v.count} open booking ${plural(v.count, "link", "links")} will not work until you upgrade again.`,
  candidateLinks: (v) => `${v.count} candidate email ${plural(v.count, "link", "links")} will not work until you upgrade again.`,
  bulkOperations: (v) =>
    `${v.count} unfinished bulk ${plural(v.count, "operation stops", "operations stop")} until you upgrade again.`,
  recordsSetAside: (v) =>
    `${v.count} ${plural(v.count, "record about a candidate is", "records about candidates are")} set aside in the database schema harly_rollback. 0.6 data exports do not include ${plural(v.count, "it", "them")}. Erasing or anonymising a person removes theirs, ${plural(v.count, "it is", "they are")} deleted after ${v.days} days, and if you will not upgrade again, discard ${plural(v.count, "it", "them")} now (harly downgrade discard).`,
  skippedChanged: (v) => `${v.record}: changed or removed while on ${DOWNGRADE_TARGET}`,
  skippedErased: (v) => `${v.record}: the candidate was erased or anonymised`,
  skippedNewer: (v) => `${v.record}: a newer row took its place`,
  skippedParent: (v) => `${v.record}: its parent was deleted`,
} satisfies Record<string, (values: Record<string, string | number>) => string>;

export type DowngradeNotice = { code: keyof typeof DOWNGRADE_NOTICES; values: Record<string, string | number> };

function conditionProblem(node: unknown): WorkflowProblem | null {
  if (!isObject(node)) return null;
  if (node.type === "leaf") {
    if (!OLD_OPERATORS.has(String(node.op))) return problemOf("operator", node.op);
    const field = node.field;
    if (isObject(field) && field.kind !== "literal" && field.kind !== "trigger") {
      const name = `${String(field.kind)}.${String(field.path)}`;
      if (!OLD_FIELDS.has(name)) return problemOf("field", name);
    }
    return null;
  }
  const children = Array.isArray(node.children) ? node.children : [node.child];
  return children.map(conditionProblem).find((problem) => problem !== null) ?? null;
}

const actionProblem = (type: unknown) =>
  OLD_ACTIONS.has(String(type)) ? null : problemOf("action", type);

/** Why 0.6 could not run this published workflow correctly, or null. */
export function workflowProblem(workflow: {
  triggerEvent: string;
  reentryPolicy: unknown;
  conditions: unknown;
  actions: unknown;
  graph: unknown;
}): WorkflowProblem | null {
  if (!OLD_TRIGGERS.has(workflow.triggerEvent)) return problemOf("trigger", workflow.triggerEvent);
  // 0.6 ignores the limit and would run it again for the same record.
  if (workflow.reentryPolicy != null) return problemOf("reentryLimit");
  const nodes = isObject(workflow.graph) && Array.isArray(workflow.graph.nodes) ? workflow.graph.nodes : [];
  for (const node of nodes as Json[]) {
    const type = String(node.type);
    if (!OLD_NODES.has(type)) return problemOf("step", type);
    if (type === "action") {
      if (Number(node.toolVersion ?? 1) > 1) return problemOf("actionVersion", node.actionType);
      const problem = actionProblem(node.actionType);
      if (problem) return problem;
    }
    if (type === "delay" && node.mode != null && !OLD_DELAY_MODES.has(String(node.mode))) {
      return problemOf("waitMode", node.mode);
    }
    if (type === "wait") {
      if (!OLD_WAIT_KINDS.has(String(node.kind))) return problemOf("waitKind", node.kind);
      if (node.eventName && !OLD_TRIGGERS.has(String(node.eventName))) return problemOf("waitEvent", node.eventName);
    }
    if (type === "condition") {
      const trees = Array.isArray(node.tree) ? node.tree : [node.tree];
      const problem = trees.map(conditionProblem).find(Boolean);
      if (problem) return problem;
    }
  }
  if (nodes.length === 0) {
    const legacy = (Array.isArray(workflow.conditions) ? workflow.conditions : []).map(conditionProblem).find(Boolean)
      ?? (Array.isArray(workflow.actions) ? (workflow.actions as Json[]) : []).map((a) => actionProblem(a.type)).find(Boolean);
    if (legacy) return legacy;
  }
  return null;
}

export type DowngradeReport = {
  state: "none" | "prepared" | "restored" | "dry-run";
  preparedAt?: string;
  /** Rows changed or held, by rule. */
  changes: Record<string, number>;
  /** What 0.6 will do differently and nothing here can prevent. */
  warnings: string[];
  /** Restore only: rows deliberately left out, with the reason. */
  skipped: string[];
  /** The same warnings and skipped rows as codes, to translate. */
  notices: DowngradeNotice[];
};

const report = (state: DowngradeReport["state"]): DowngradeReport => ({
  state,
  changes: {},
  warnings: [],
  skipped: [],
  notices: [],
});

function notice(out: DowngradeReport, code: DowngradeNotice["code"], values: DowngradeNotice["values"] = {}) {
  (code.startsWith("skipped") ? out.skipped : out.warnings).push(DOWNGRADE_NOTICES[code](values));
  out.notices.push({ code, values });
}

const count = (out: DowngradeReport, rule: string, by = 1) => {
  if (by > 0) out.changes[rule] = (out.changes[rule] ?? 0) + by;
};

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

// Text, then cast in SQL. Drizzle replaces the JSON and date serialisers of a
// client it wraps (the web app's, and `migrate`'s), so neither is used here.
const json = (value: unknown) => JSON.stringify(value);

async function journalExists(sql: Sql | Tx): Promise<boolean> {
  const [row] = await sql`select to_regclass('harly_rollback.state') is not null as ok`;
  return row!.ok === true;
}

/** True between `prepare` and `restore`; scheduled jobs must not run then. */
export async function downgradePreparedAt(sql: Sql | Tx): Promise<Date | null> {
  if (!(await journalExists(sql))) return null;
  const [row] = await sql`select prepared_at from harly_rollback.state`;
  return row ? new Date(row.prepared_at as string) : null;
}

/** Changes named columns of one row and remembers the values on both sides. */
async function change(
  tx: Tx,
  out: DowngradeReport,
  rule: string,
  table: string,
  key: string,
  id: string,
  values: Json,
  options: { journal?: boolean } = {},
) {
  const columns = Object.keys(values);
  const read = async () => {
    const [row] = await tx.unsafe(
      `select to_jsonb(t) as row from ${ident(table)} t where t.${ident(key)}::text = $1 for update`,
      [id],
    );
    return Object.fromEntries(columns.map((c) => [c, (row!.row as Json)[c] ?? null]));
  };
  const before = await read();
  await tx.unsafe(
    `update ${ident(table)} t set (${columns.map(ident).join(",")}) = row(${columns.map((c) => `r.${ident(c)}`).join(",")})
       from jsonb_populate_record(null::${ident(table)}, $1::text::jsonb) r where t.${ident(key)}::text = $2`,
    [json(values), id],
  );
  if (options.journal !== false) {
    await tx`insert into harly_rollback.journal (rule, op, tbl, key_column, key, before, after)
      values (${rule}, 'update', ${table}, ${key}, ${id}, ${json(before)}::text::jsonb, ${json(await read())}::text::jsonb)`;
  }
  count(out, rule);
}

/** Every foreign key pointing at `table`. */
async function referencesTo(tx: Tx, table: string) {
  return tx<{ child: string; child_columns: string[]; parent_columns: string[]; on_delete: string }[]>`
    select c.relname as child, con.confdeltype::text as on_delete,
      (select array_agg(a.attname::text order by k.n) from unnest(con.conkey) with ordinality k(num, n)
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.num) as child_columns,
      (select array_agg(a.attname::text order by k.n) from unnest(con.confkey) with ordinality k(num, n)
        join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.num) as parent_columns
    from pg_constraint con join pg_class c on c.oid = con.conrelid
    where con.contype = 'f' and con.confrelid = ${`public.${table}`}::regclass`;
}

/** How long a row about a person may wait here for the upgrade back. */
export const HELD_DAYS = 180;

const PERSON_TOKEN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const EMAIL_TOKEN = "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}";

/**
 * Whose data each row is, so erasing that person on 0.6 can remove it: every
 * candidate, application, interview or address the row mentions.
 */
async function peopleOf(tx: Tx, rows: Json[]): Promise<string[][]> {
  const found = await tx.unsafe(
    `with rows as (select n, v::text as body from jsonb_array_elements($1::text::jsonb) with ordinality as r(v, n)),
      ids as (select distinct n, m[1]::uuid as id from rows, regexp_matches(body, '(${PERSON_TOKEN})', 'g') as m),
      addresses as (select distinct n, lower(m[1]) as email from rows, regexp_matches(body, '(${EMAIL_TOKEN})', 'g') as m)
     select n, array_agg(distinct person) as people from (
       select ids.n, c.id as person from ids join candidates c on c.id = ids.id
       union all select ids.n, a.candidate_id from ids join applications a on a.id = ids.id
       union all select ids.n, i.candidate_id from ids join interviews i on i.id = ids.id
       union all select addresses.n, c.id from addresses join candidates c on lower(c.email) = addresses.email
     ) p group by n`,
    [json(rows)],
  );
  const byRow = new Map(found.map((r) => [Number(r.n), r.people as string[]]));
  return rows.map((_, index) => byRow.get(index + 1) ?? []);
}

/**
 * Triggers, because 0.6 has no code for this and its own erasure must still
 * reach what was set aside: a deleted or anonymised candidate takes their
 * journal rows, and what 0.7 keeps in tables 0.6 cannot see; a deleted
 * workspace takes its own; and nothing about a person waits more than
 * ${HELD_DAYS} days. `drop schema harly_rollback cascade` removes them all.
 */
const FORGET_TRIGGERS = `
  create or replace function harly_rollback.forget() returns trigger language plpgsql as $$
  begin
    delete from harly_rollback.journal where people && array[old.id];
    delete from public.application_drafts where workspace_id = old.workspace_id and lower(email) = lower(old.email);
    delete from public.job_alert_subscriptions where workspace_id = old.workspace_id and lower(email) = lower(old.email);
    delete from public.candidate_links where candidate_id = old.id;
    update public.import_items set data = null, candidate_email = null
      where workspace_id = old.workspace_id and lower(candidate_email) = lower(old.email);
    return null;
  end $$;
  create or replace function harly_rollback.follow_merge() returns trigger language plpgsql as $$
  begin
    update harly_rollback.journal set people = people || new.merged_into_id where people && array[new.id];
    return null;
  end $$;
  create or replace function harly_rollback.forget_workspace() returns trigger language plpgsql as $$
  begin
    delete from harly_rollback.journal where workspace_id = old.id;
    return null;
  end $$;
  create or replace function harly_rollback.expire() returns trigger language plpgsql as $$
  begin
    delete from harly_rollback.journal where op = 'delete' and held_at < now() - interval '${HELD_DAYS} days';
    return null;
  end $$;
  create or replace trigger harly_rollback_erased after delete on public.candidates
    for each row execute function harly_rollback.forget();
  create or replace trigger harly_rollback_anonymized after update of anonymized_at on public.candidates
    for each row when (old.anonymized_at is null and new.anonymized_at is not null)
    execute function harly_rollback.forget();
  create or replace trigger harly_rollback_merged after update of merged_into_id on public.candidates
    for each row when (new.merged_into_id is not null) execute function harly_rollback.follow_merge();
  create or replace trigger harly_rollback_workspace after delete on public.organization
    for each row execute function harly_rollback.forget_workspace();
  create or replace trigger harly_rollback_expiry after insert on public.cron_runs
    for each statement execute function harly_rollback.expire()`;

/**
 * Moves rows into the journal, with whatever the database would cascade to, so
 * they can be put back exactly. Children are journalled first: restore replays
 * backwards and recreates parents first.
 */
async function hold(
  tx: Tx,
  out: DowngradeReport,
  rule: string,
  table: string,
  rows: Json[],
  /** Per row, the people and workspace of the row it hangs from. */
  inherited?: { people: string[]; workspace: unknown }[],
): Promise<void> {
  if (rows.length === 0) return;
  const own = await peopleOf(tx, rows);
  const owners = rows.map((row, index) => ({
    people: [...new Set([...own[index]!, ...(inherited?.[index]?.people ?? [])])],
    workspace: row.workspace_id ?? inherited?.[index]?.workspace ?? null,
  }));
  for (const fk of await referencesTo(tx, table)) {
    if (fk.on_delete !== "c" && fk.on_delete !== "n") continue;
    // Composite keys are (workspace_id, id): the last column identifies the row.
    const childColumn = fk.child_columns.at(-1)!;
    const parentColumn = fk.parent_columns.at(-1)!;
    const values = rows.map((row) => String(row[parentColumn]));
    const children = (
      await tx.unsafe(
        `select to_jsonb(t) as row from ${ident(fk.child)} t where t.${ident(childColumn)}::text = any($1::text[])`,
        [values],
      )
    ).map((r) => r.row as Json);
    if (children.length === 0) continue;
    const parents = new Map(rows.map((row, index) => [String(row[parentColumn]), owners[index]!]));
    if (fk.on_delete === "c") {
      await hold(tx, out, rule, fk.child, children, children.map((c) => parents.get(String(c[childColumn]))!));
    }
    else for (const child of children) await change(tx, out, rule, fk.child, "id", String(child.id), { [childColumn]: null });
  }
  for (const [index, row] of rows.entries()) {
    const { people, workspace } = owners[index]!;
    await tx`insert into harly_rollback.journal (rule, op, tbl, before, people, workspace_id)
      values (${rule}, 'delete', ${table}, ${json(row)}::text::jsonb,
        ${`{${people.join(",")}}`}::uuid[], ${workspace as string | null})`;
    const keys = Object.keys(row).filter((k) => k === "id");
    if (keys.length) await tx.unsafe(`delete from ${ident(table)} where id::text = $1`, [String(row.id)]);
    else await tx.unsafe(`delete from ${ident(table)} t where to_jsonb(t) = $1::text::jsonb`, [json(row)]);
    count(out, rule);
  }
}

const rowsOf = (result: readonly Record<string, unknown>[]) => result.map((r) => r.row as Json);

async function applyRules(tx: Tx, out: DowngradeReport) {
  // 1. Automations 0.6 cannot parse. One of them blocks every event behind it.
  const workflows = await tx`
    select w.id, w.name, w.trigger_event, w.reentry_policy, w.conditions, w.actions, v.graph
    from workflow_definitions w
    left join workflow_definition_versions v on v.id = w.published_version_id
    where w.enabled and w.status = 'published' and w.deleted_at is null`;
  for (const w of workflows) {
    const problem = workflowProblem({
      triggerEvent: w.trigger_event,
      reentryPolicy: w.reentry_policy,
      conditions: w.conditions,
      actions: w.actions,
      graph: w.graph,
    });
    if (!problem) continue;
    await change(tx, out, "automations_paused", "workflow_definitions", "id", w.id, { enabled: false });
    notice(out, "automationPaused", { name: w.name, ...problem });
    const runs = await tx`select id from workflow_runs where workflow_id = ${w.id}
      and engine_version = 2 and logical_status in ('queued', 'waiting', 'running')`;
    for (const run of runs) {
      await change(tx, out, "runs_parked", "workflow_runs", "id", run.id, {
        next_attempt_at: "2100-01-01T00:00:00+00:00",
        logical_status: "waiting",
        locked_by: null,
        locked_at: null,
        lease_until: null,
      });
    }
  }

  // 2. "Never" and "ask first" for stage emails: 0.6 only knows the stage switch.
  // "Never" on the workspace or job outranks what is below, as in features/comms/policy.ts.
  const stages = await tx`
    select s.id, s.email_config from job_stages s
    join jobs j on j.id = s.job_id
    left join workspace_settings w on w.organization_id = j.workspace_id
    where ('never' in (w.stage_email_policy, j.stage_email_mode)
        or coalesce(s.email_mode, j.stage_email_mode, w.stage_email_policy) in ('never', 'ask'))
      and coalesce((s.email_config->>'candidateUpdatesEnabled')::boolean, true)`;
  for (const stage of stages) {
    await change(tx, out, "stage_emails_off", "job_stages", "id", stage.id, {
      email_config: { ...(stage.email_config as Json), candidateUpdatesEnabled: false },
    });
  }

  // 2b. A held rejection whose previous step was archived since: 0.7 shows the
  // candidate the step they were moved to, 0.6 only reads the history and would
  // show none.
  const moved = await tx`
    select h.id, s.id as stage_id
    from activity_events a
    join applications app on app.id = a.entity_id and app.status = 'rejected'
    join application_stage_history h on h.workspace_id = a.workspace_id and h.id::text = a.metadata->>'emailEventId'
    join job_stages s on s.workspace_id = a.workspace_id and s.id::text = a.metadata->>'candidateStageId'
    left join email_outbox o on o.workspace_id = a.workspace_id and o.dedupe_key = 'pipeline:' || (a.metadata->>'emailEventId')
    where a.entity_type = 'application' and a.type = 'application.rejected'
      and h.from_stage_id is distinct from s.id
      and o.status is distinct from 'sent'
      and (o.status = 'cancelled' or (a.metadata->>'candidateNoticeAt')::timestamptz > now())`;
  for (const history of moved) {
    await change(tx, out, "held_steps_kept", "application_stage_history", "id", history.id, {
      from_stage_id: history.stage_id,
    });
  }

  // 3. Queued email 0.6 would mark failed and never send.
  await hold(tx, out, "emails_held", "email_outbox", rowsOf(await tx`
    select to_jsonb(t) as row from email_outbox t
    where status in ('pending', 'processing', 'failed') and kind <> all(${OLD_EMAIL_KINDS})`));

  // Integrations 0.6 does not track, so its dashboard has no name for them.
  await hold(tx, out, "integration_health_held", "integration_health", rowsOf(await tx`
    select to_jsonb(t) as row from integration_health t
    where state <> 'connected' and integration <> all(${[...OLD_HEALTH_KEYS]})`));

  // 4. Events 0.6 would drop, and scoreless ones its conditions would misread.
  await hold(tx, out, "events_held", "domain_event_outbox", rowsOf(await tx`
    select to_jsonb(t) as row from domain_event_outbox t
    where (
        event_name <> all(${OLD_DOMAIN_EVENTS}) and created_at > now() - interval '7 days'
        and (published_at is null or automations_dispatched_at is null)
      ) or (
        event_name = 'evaluation.completed' and automations_dispatched_at is null
        and payload->'evaluation'->>'score' is null
      )`));

  // 5. Scoreless evaluations crash the 0.6 candidate profile. There is no score
  //    that means "none", so the whole evaluation waits here.
  await hold(tx, out, "evaluations_held", "ai_evaluations", rowsOf(await tx`
    select to_jsonb(t) as row from ai_evaluations t
    where score is null or recommendation::text = 'needs_information'`));
  await hold(tx, out, "evaluation_jobs_held", "evaluation_jobs", rowsOf(await tx`
    select to_jsonb(t) as row from evaluation_jobs t
    where run_id is not null and status in ('pending', 'failed', 'running')`));

  // 6. Calendar syncs for providers 0.6 would give up on.
  await hold(tx, out, "syncs_held", "interview_syncs", rowsOf(await tx`
    select to_jsonb(t) as row from interview_syncs t
    where provider::text <> all(${OLD_SYNC_PROVIDERS}) and status in ('pending', 'failed')`));

  // 7. A paused or filtered webhook would receive everything again.
  const endpoints = await tx`select id, url from webhook_endpoints
    where enabled and (paused_at is not null or filters is not null)`;
  for (const endpoint of endpoints) {
    await change(tx, out, "webhooks_off", "webhook_endpoints", "id", endpoint.id, { enabled: false });
  }

  // 7b. 0.6 signs with one secret. Half way through a rotation that has to be the
  //     outgoing one, which is what signs the usual header until the switch.
  const rotating = await tx`select id, url, secret_switch_at, previous_secret_ciphertext, previous_secret_iv, previous_secret_tag
    from webhook_endpoints where secret_switch_at > now() and previous_secret_ciphertext is not null`;
  for (const endpoint of rotating) {
    await change(tx, out, "webhooks_secret", "webhook_endpoints", "id", endpoint.id, {
      secret_ciphertext: endpoint.previous_secret_ciphertext,
      secret_iv: endpoint.previous_secret_iv,
      secret_tag: endpoint.previous_secret_tag,
    });
  }
  if (rotating.length > 0) {
    out.warnings.push(
      `${rotating.length} webhook secret rotations are half way. 0.6 signs with the old secret until you upgrade again: a receiver that already dropped it must take it back.`,
    );
  }

  // 8. 0.6 retention does not know talent consent and anonymisation is final.
  const consenting = await tx`
    select s.organization_id as id from workspace_settings s
    where s.data_retention_enabled and exists (
      select 1 from talent_consents c where c.workspace_id = s.organization_id
        and c.withdrawn_at is null and c.superseded_at is null and c.expires_at > now())`;
  for (const workspace of consenting) {
    await change(tx, out, "retention_paused", "workspace_settings", "organization_id", workspace.id, {
      data_retention_enabled: false,
    });
  }

  // 9. 0.6 has no job that expires import credentials. Erased, not held.
  const runs = await tx`select id from import_runs where credentials_ciphertext is not null`;
  for (const run of runs) {
    await change(tx, out, "import_credentials_erased", "import_runs", "id", run.id, {
      credentials_ciphertext: null,
      credentials_iv: null,
      credentials_tag: null,
      credentials_expire_at: null,
    }, { journal: false });
  }

  // Staged import rows hold names and addresses that 0.6 erasure cannot find,
  // and without them an unfinished run cannot go on: it is cancelled. Running
  // the import again adds nothing twice.
  const unfinished = await tx`update import_runs set status = 'cancelled', finished_at = now(), locked_at = null, locked_by = null
    where status not in ('completed', 'completed_with_errors', 'failed', 'cancelled', 'undoing', 'undone') returning id`;
  if (unfinished.length > 0) {
    notice(out, "importsCancelled", { count: unfinished.length });
  }
  const staged = await tx`update import_items set data = null, candidate_email = null
    where data is not null or candidate_email is not null returning id`;
  for (let i = 0; i < staged.length; i += 1) count(out, "import_staged_data_erased");

  // 10. 0.6 anonymises without knowing this column, so the skills and employers
  //     it copies would stay. Derived: this release writes it again.
  const searchable = await tx`update candidates set search_text = null where search_text is not null returning id`;
  count(out, "search_text_erased", searchable.length);

  // 11. 0.7 stops reminding about feedback once an application is closed; 0.6
  //     would email the reviewers again. A spent reminder count stops it.
  const closed = await tx`select r.id from interview_feedback_requests r
    left join interviews i on i.id = r.interview_id
    join applications app on app.id = coalesce(r.application_id, i.application_id)
    where r.status = 'pending' and r.reminder_count < ${OLD_FEEDBACK_REMINDERS} and app.status <> 'active'`;
  for (const request of closed) {
    await change(tx, out, "feedback_reminders_off", "interview_feedback_requests", "id", request.id, {
      reminder_count: OLD_FEEDBACK_REMINDERS,
    });
  }

  // What has no 0.6 equivalent.
  const [gaps] = await tx`select
    (select count(*) from workspace_settings where application_received_email = false)::int as received_off,
    (select count(*) from job_stages where team_notice is not null)::int as team_notice,
    (select count(*) from workspace_settings where candidate_sender_mode = 'workspace')::int as team_sender,
    (select count(*) from notification_preferences)::int as preferences,
    (select count(*) from interview_invitations where status = 'open')::int as invitations,
    (select count(*) from candidate_links where used_at is null and revoked_at is null and expires_at > now())::int as links,
    (select count(*) from bulk_operations where status in ('queued', 'running'))::int as bulk`;
  if (gaps!.received_off > 0) notice(out, "receivedEmail");
  if (gaps!.team_notice > 0) notice(out, "teamNotice", { count: gaps!.team_notice });
  if (gaps!.team_sender > 0) notice(out, "teamSender");
  if (gaps!.preferences > 0) notice(out, "preferences");
  if (gaps!.invitations > 0) notice(out, "bookingLinks", { count: gaps!.invitations });
  if (gaps!.links > 0) notice(out, "candidateLinks", { count: gaps!.links });
  if (gaps!.bulk > 0) notice(out, "bulkOperations", { count: gaps!.bulk });
  const [held] = await tx`select count(*)::int as n from harly_rollback.journal where cardinality(people) > 0`;
  if (held!.n > 0) notice(out, "recordsSetAside", { count: held!.n, days: HELD_DAYS });
}

class DryRun extends Error {}

/** `check` runs every rule and rolls it back, so it reports exactly what `prepare` would do. */
export async function prepareDowngrade(sql: Sql, options: { dryRun?: boolean } = {}): Promise<DowngradeReport> {
  const out = report(options.dryRun ? "dry-run" : "prepared");
  try {
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('harly-downgrade'))`;
      await tx.unsafe(`
        create schema if not exists harly_rollback;
        create table if not exists harly_rollback.state (id boolean primary key default true check (id), prepared_at timestamptz not null default now());
        create table if not exists harly_rollback.journal (seq bigserial primary key, rule text not null, op text not null,
          tbl text not null, key_column text, key text, before jsonb not null, after jsonb,
          people uuid[] not null default '{}', workspace_id text, held_at timestamptz not null default now())`);
      await tx.unsafe(FORGET_TRIGGERS);
      await tx`insert into harly_rollback.state default values on conflict (id) do nothing`;
      // Running it again holds whatever was written since, on top of the first pass.
      await applyRules(tx, out);
      if (options.dryRun) throw new DryRun();
    });
  } catch (error) {
    if (!(error instanceof DryRun)) throw error;
  }
  return out;
}

/** Puts back everything `prepare` held, unless the person it belongs to was erased meanwhile. */
export async function restoreDowngrade(sql: Sql): Promise<DowngradeReport> {
  const out = report("restored");
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('harly-downgrade'))`;
    if (!(await journalExists(tx))) {
      out.state = "none";
      return;
    }
    const entries = await tx`select * from harly_rollback.journal order by seq desc`;
    for (const entry of entries) {
      const table = ident(entry.tbl);
      const before = entry.before as Json;
      const what = `${entry.tbl} ${entry.key ?? before.id ?? ""} (${entry.rule})`;
      if (entry.op === "update") {
        const columns = Object.keys(before);
        // Only if it still holds what prepare wrote: an edit made on 0.6 wins.
        const changed = await tx.unsafe(
          `update ${table} t set (${columns.map(ident).join(",")}) = row(${columns.map((c) => `r.${ident(c)}`).join(",")})
             from jsonb_populate_record(null::${table}, $1::text::jsonb) r
           where t.${ident(entry.key_column)}::text = $2 and to_jsonb(t) @> $3::text::jsonb returning 1`,
          [json(before), entry.key, json(entry.after)],
        );
        if (changed.length === 0) notice(out, "skippedChanged", { record: what });
        else count(out, entry.rule);
        continue;
      }
      // The triggers remove these as it happens; checked again in case they were dropped.
      const [gone] = await tx`select 1 from harly_rollback.journal j, unnest(j.people) as person
        where j.seq = ${entry.seq} and not exists (
          select 1 from candidates c where c.id = person and c.anonymized_at is null)`;
      if (gone) {
        notice(out, "skippedErased", { record: `${entry.tbl} (${entry.rule})` });
        continue;
      }
      // Email that waited more than three days is stale: keep it, do not send it.
      const row =
        entry.tbl === "email_outbox" && Date.now() - Date.parse(String(before.created_at)) > 72 * 3_600_000
          ? { ...before, status: "cancelled", last_error: "Held while on an older version; review before retrying." }
          : entry.tbl === "email_outbox"
            ? { ...before, status: "pending", locked_at: null, locked_by: null }
            : before;
      const columns = (await tx`select attname as name from pg_attribute where attrelid = ${`public.${entry.tbl}`}::regclass
        and attnum > 0 and not attisdropped and attgenerated = ''`).map((c) => ident(c.name)).join(",");
      try {
        const inserted = await tx.savepoint((sp) =>
          sp.unsafe(
            `insert into ${table} (${columns}) overriding system value
             select ${columns} from jsonb_populate_record(null::${table}, $1::text::jsonb)
             on conflict do nothing returning 1`,
            [json(row)],
          ),
        );
        if (inserted.length === 0) notice(out, "skippedNewer", { record: what });
        else count(out, entry.rule);
      } catch (error) {
        // Foreign key: what it belonged to was deleted while on the old version.
        if ((error as { code?: string }).code !== "23503") throw error;
        notice(out, "skippedParent", { record: what });
      }
    }
    // Time automations were off all along: nothing that came due then is replayed.
    await tx`update workflow_definitions set time_activated_at = now() where next_scan_at is not null`;
    // People 0.6 anonymised meanwhile: let this release's clean-up go over them,
    // which knows the columns 0.6 does not.
    await tx`update activity_events set metadata = metadata - 'redactionVersion' - 'settled'
      where type = 'candidate.anonymized' and created_at > (select prepared_at from harly_rollback.state)`;
    await tx.unsafe("drop schema harly_rollback cascade");
  });
  return out;
}

/**
 * Whether an older release has run since `prepare`: its scheduler records
 * successful runs, a prepared installation on this release records none. Used
 * to restore by itself when the upgrade back migrates.
 */
export async function olderReleaseHasRun(sql: Sql): Promise<boolean> {
  if (!(await journalExists(sql))) return false;
  const [row] = await sql`select exists (select 1 from cron_runs
    where status = 'succeeded' and created_at > (select prepared_at from harly_rollback.state)) as ran`;
  return row!.ran === true;
}

export async function downgrade(sql: Sql, action: "status" | "check" | "prepare" | "restore"): Promise<DowngradeReport> {
  if (action === "restore") return restoreDowngrade(sql);
  if (action !== "status") return prepareDowngrade(sql, { dryRun: action === "check" });
  const preparedAt = await downgradePreparedAt(sql);
  return { ...report(preparedAt ? "prepared" : "none"), preparedAt: preparedAt?.toISOString() };
}
