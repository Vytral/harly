import "server-only";

import { sql, type SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

import { schema, type db } from "@harly/db";

import type { Tx } from "@/features/candidates/lifecycle/contract";

/**
 * What an imported person and application looked like, to tell later whether
 * anyone touched them. Every table of the schema that names a candidate or an
 * application counts, so a table added later protects records without a change
 * here.
 */

export type Fingerprint = {
  person: string | null;
  application: string | null;
  stage: string | null;
  status: string | null;
  flags: string[];
  personRows: Record<string, number>;
  applicationRows: Record<string, number>;
};

export type FingerprintTarget = {
  candidateId: string;
  applicationId: string | null;
  /** The resume the run itself added, which is not somebody's work. */
  fileId?: string | null;
};

/** Written by the import itself, derived in the background, or compared apart. */
const IGNORED_TABLES = new Set([
  "applications",
  "candidates",
  "import_items",
  "candidate_embeddings",
  "sample_data_items",
]);

const allTables = () =>
  (Object.values(schema) as unknown[])
    .filter((value): value is PgTable => value instanceof PgTable)
    .map((table) => getTableConfig(table));

const referencing = (column: string) =>
  allTables()
    .filter((table) => !IGNORED_TABLES.has(table.name) && table.columns.some((c) => c.name === column))
    .map((table) => table.name);

let tables: { candidate: string[]; application: string[]; scoped: Set<string> } | undefined;

const list = (values: readonly string[]) =>
  sql.join(values.map((value) => sql`${value}`), sql`, `);

export async function fingerprints(
  tx: Tx | typeof db,
  workspaceId: string,
  targets: readonly FingerprintTarget[],
): Promise<Fingerprint[]> {
  if (targets.length === 0) return [];
  const known = (tables ??= {
    candidate: referencing("candidate_id"),
    application: referencing("application_id"),
    scoped: new Set(allTables().filter((t) => t.columns.some((c) => c.name === "workspace_id")).map((t) => t.name)),
  });
  // The ids stay uncast and the workspace is named, so that indexes are used.
  const counts = (scope: "person" | "application", table: string, column: string, ids: readonly string[], extra: SQL = sql``) =>
    sql`select ${scope}::text as scope, ${table}::text as name, ${sql.identifier(column)}::text as key, count(*)::int as n from ${sql.identifier(table)} where ${sql.identifier(column)} in (${list(ids)})${known.scoped.has(table) ? sql` and "workspace_id" = ${workspaceId}` : sql``}${extra} group by 3`;
  const candidateIds = [...new Set(targets.map((t) => t.candidateId))];
  const applicationIds = [...new Set(targets.flatMap((t) => (t.applicationId ? [t.applicationId] : [])))];
  const fileIds = targets.flatMap((t) => (t.fileId ? [t.fileId] : []));

  const people = (await tx.execute(sql`
    select "id"::text as id, md5((to_jsonb(c) - 'updated_at' - 'last_activity_at')::text) as hash,
      "deleted_at" is not null as trashed, "anonymized_at" is not null as anonymized, "merged_into_id" is not null as merged
    from "candidates" c where "id" in (${list(candidateIds)})
  `)) as unknown as { id: string; hash: string; trashed: boolean; anonymized: boolean; merged: boolean }[];
  const apps = applicationIds.length
    ? ((await tx.execute(sql`
        select "id"::text as id, md5((to_jsonb(a) - 'updated_at' - 'pipeline_order')::text) as hash,
          "current_stage_id"::text as stage, "status"::text as status
        from "applications" a where "id" in (${list(applicationIds)})
      `)) as unknown as { id: string; hash: string; stage: string | null; status: string }[])
    : [];

  const queries: SQL[] = [
    counts("person", "applications", "candidate_id", candidateIds),
    counts("person", "candidate_duplicate_dismissals", "candidate_a_id", candidateIds),
    counts("person", "candidate_duplicate_dismissals", "candidate_b_id", candidateIds),
    counts("person", "document_associations", "target_id", candidateIds, sql` and "target_type" = 'candidate'`),
    counts("person", "activity_events", "entity_id", candidateIds, sql` and "entity_type" = 'candidate'`),
    ...known.candidate.map((table) =>
      counts("person", table, "candidate_id", candidateIds,
        table === "candidate_files" && fileIds.length ? sql` and "id"::text not in (${list(fileIds)})` : sql``),
    ),
  ];
  if (applicationIds.length) {
    queries.push(
      counts("application", "document_associations", "target_id", applicationIds, sql` and "target_type" = 'application'`),
      counts("application", "activity_events", "entity_id", applicationIds, sql` and "entity_type" = 'application'`),
      ...known.application.map((table) => counts("application", table, "application_id", applicationIds)),
    );
  }
  const rows = (await tx.execute(sql.join(queries, sql` union all `))) as unknown as {
    scope: "person" | "application";
    name: string;
    key: string;
    n: number;
  }[];

  const byKey = new Map<string, Record<string, number>>();
  for (const row of rows) {
    const key = `${row.scope}:${row.key}`;
    const entry = byKey.get(key) ?? {};
    entry[row.name] = (entry[row.name] ?? 0) + row.n;
    byKey.set(key, entry);
  }

  return targets.map(({ candidateId, applicationId }) => {
    const person = people.find((row) => row.id === candidateId);
    const app = apps.find((row) => row.id === applicationId);
    return {
      person: person?.hash ?? null,
      application: app?.hash ?? null,
      stage: app?.stage ?? null,
      status: app?.status ?? null,
      flags: (["anonymized", "merged", "trashed"] as const).filter((flag) => person?.[flag]),
      personRows: byKey.get(`person:${candidateId}`) ?? {},
      applicationRows: applicationId ? (byKey.get(`application:${applicationId}`) ?? {}) : {},
    };
  });
}

/** In the order a person would want to hear them. */
const REASON_TABLES: ReadonlyArray<[string, readonly string[]]> = [
  ["other_applications", ["applications"]],
  ["messages", ["mail_threads", "mail_messages", "email_outbox", "candidate_messages", "mail_idempotency_keys", "team_email_queue"]],
  ["interviews", ["interviews", "interview_feedback_requests", "interview_invitations"]],
  ["offers", ["offers", "hiring_decisions"]],
  ["scorecards", ["scorecards", "ai_evaluations", "ai_evaluation_revisions", "evaluation_reviews", "evaluation_jobs"]],
  ["notes", ["candidate_notes"]],
  ["tasks", ["tasks"]],
  ["documents", ["candidate_files", "document_associations", "document_requests", "document_request_packages"]],
  ["tags", ["candidate_tags"]],
  ["consent", ["consent_records", "talent_consents"]],
  ["moved", ["application_stage_history"]],
];

function changedRows(before: Record<string, number>, after: Record<string, number>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (name) => (before[name] ?? 0) !== (after[name] ?? 0),
  );
}

/**
 * Why `now` is no longer what was imported, or null when nothing changed.
 * With `applicationOnly` the person was there before the import and stays, so
 * only what concerns the application counts.
 */
export function changeReason(before: Fingerprint, now: Fingerprint, applicationOnly: boolean): string | null {
  if (!applicationOnly) {
    const flag = now.flags.find((value) => !before.flags.includes(value));
    if (flag) return flag;
  }
  if (before.application && !now.application) return "application_removed";
  if (before.stage !== now.stage) return "moved";
  if (before.status !== now.status) return "status_changed";
  const changed = [
    ...changedRows(before.applicationRows, now.applicationRows),
    ...(applicationOnly ? [] : changedRows(before.personRows, now.personRows)),
  ];
  const known = REASON_TABLES.find(([, names]) => changed.some((name) => names.includes(name)));
  if (known) return known[0];
  if (before.application !== now.application || (!applicationOnly && before.person !== now.person)) return "edited";
  if (changed.includes("activity_events")) return "activity";
  return changed.length > 0 ? "other_records" : null;
}
