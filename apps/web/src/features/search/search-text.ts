import "server-only";

import { sql, type SQL } from "drizzle-orm";

import { db } from "@harly/db";

import { RECORDED_ACTIVITY } from "@/features/filters/backfill";

/**
 * Keeps `candidates.search_text` (lower-cased skills, employers and titles from
 * the profile and its parsed resumes). A cron fills it; whatever removes some of
 * that rewrites it at once; anonymizing and merging clear it for good.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const BATCH = 500;
const MAX_BATCHES = 20;

const list = (column: string) =>
  `case when jsonb_typeof(${column}) = 'array' then ${column} else '[]'::jsonb end`;

// Refers to the row of `candidates` in the enclosing statement. The values are
// ordered so an unchanged profile always produces the same text.
const SEARCH_TEXT = sql.raw(`lower(coalesce((
  select string_agg(value, E'\\n' order by value) from (
    select skill.value from jsonb_array_elements_text(${list("candidates.skills")}) as skill(value)
    union
    select concat_ws(' ', job.value->>'title', job.value->>'company')
      from jsonb_array_elements(${list("candidates.experience_entries")}) as job(value)
    union
    select skill.value from candidate_files f
      cross join lateral jsonb_array_elements_text(${list("f.parsed_skills")}) as skill(value)
      where f.candidate_id = candidates.id and f.workspace_id = candidates.workspace_id
    union
    select concat_ws(' ', job.value->>'title', job.value->>'company') from candidate_files f
      cross join lateral jsonb_array_elements(${list("f.parsed_experience")}) as job(value)
      where f.candidate_id = candidates.id and f.workspace_id = candidates.workspace_id
  ) as part(value)
  where value <> ''
), ''))`);

/**
 * Writes the text of these people from what they hold now. The rows are locked
 * first (without blocking a new application that references them), so the statement that reads their resumes starts after anyone who held
 * them has committed and cannot put back what that one removed.
 */
async function write(tx: Tx, ids: SQL, only: SQL = sql`true`, also: SQL = sql``): Promise<number> {
  await tx.execute(sql`select 1 from candidates where id in (${ids}) order by id for no key update`);
  const rows = await tx.execute(sql`
    update candidates set search_text = ${SEARCH_TEXT}${also}
    where candidates.id in (${ids}) and candidates.anonymized_at is null and ${only}
    returning candidates.id
  `);
  return rows.length;
}

const uuids = (ids: readonly string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

/**
 * Call in the transaction that removes a resume or a profile entry, after it:
 * what is gone stops being searchable when that commits.
 */
export async function rewriteSearchText(tx: Tx, workspaceId: string, candidateIds: readonly string[]): Promise<void> {
  if (candidateIds.length === 0) return;
  const own = sql`select id from candidates where workspace_id = ${workspaceId} and id in (${uuids(candidateIds)})`;
  await write(tx, own);
}

/**
 * Fills rows that have no text yet, in short batches a cron can stop anywhere,
 * then rewrites those whose profile or resume changed since the last run of
 * `job` that reported `searchTextUpdated`.
 */
export async function refreshCandidateSearchText(
  job: string,
  { batch = BATCH, maxBatches = MAX_BATCHES }: { batch?: number; maxBatches?: number } = {},
): Promise<number> {
  let updated = 0;
  for (let run = 0; run < maxBatches; run += 1) {
    const pending = (await db.execute(sql`
      select c.id from organization o
      cross join lateral (
        select id from candidates
        where workspace_id = o.id and search_text is null
          and deleted_at is null and anonymized_at is null
        limit ${batch}
      ) c
      limit ${batch}
    `)) as unknown as { id: string }[];
    if (pending.length === 0) break;
    // After an upgrade the activity date is missing too. One write for both:
    // every rewrite of a row adds an entry to each of its indexes.
    updated += await db.transaction((tx) =>
      write(
        tx,
        uuids(pending.map((row) => row.id)),
        sql`candidates.search_text is null`,
        sql`, last_activity_at = coalesce(candidates.last_activity_at, ${RECORDED_ACTIVITY})`,
      ),
    );
    if (pending.length < batch) break;
  }

  // The margin covers rows written while the previous run was finishing.
  const stale = (await db.execute(sql`
    with since as (
      select coalesce(
        (select max(created_at) from cron_runs where job = ${job} and counters ? 'searchTextUpdated'),
        now() - interval '7 days'
      ) - interval '10 minutes' as at
    ), changed as (
      select c.id from organization o
      join candidates c on c.workspace_id = o.id and c.deleted_at is null
      where c.updated_at > (select at from since)
      union
      select candidate_id from candidate_files where updated_at > (select at from since)
    )
    select candidates.id from candidates join changed on changed.id = candidates.id
    where candidates.search_text is not null
      and candidates.deleted_at is null and candidates.anonymized_at is null
      and candidates.search_text is distinct from ${SEARCH_TEXT}
  `)) as unknown as { id: string }[];
  for (let at = 0; at < stale.length; at += batch) {
    const ids = uuids(stale.slice(at, at + batch).map((row) => row.id));
    updated += await db.transaction((tx) => write(tx, ids, sql`candidates.search_text is not null`));
  }
  return updated;
}
