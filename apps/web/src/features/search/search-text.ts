import "server-only";

import { sql } from "drizzle-orm";

import { db } from "@harly/db";

/**
 * Keeps `candidates.search_text` (lower-cased skills, employers and titles from
 * the profile and its parsed resumes). Filled here rather than by each writer of
 * a profile; anonymizing and merging clear it, and those rows are never refilled.
 */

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
    const rows = await db.execute(sql`
      with pending as (
        select c.id from organization o
        cross join lateral (
          select id from candidates
          where workspace_id = o.id and search_text is null
            and deleted_at is null and anonymized_at is null
          limit ${batch}
          for update skip locked
        ) c
        limit ${batch}
      )
      update candidates set search_text = ${SEARCH_TEXT}
      from pending
      where candidates.id = pending.id and candidates.search_text is null
        and candidates.anonymized_at is null
      returning candidates.id
    `);
    updated += rows.length;
    if (rows.length < batch) break;
  }

  // The margin covers rows written while the previous run was finishing.
  const rewritten = await db.execute(sql`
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
    update candidates set search_text = ${SEARCH_TEXT}
    from changed
    where candidates.id = changed.id and candidates.search_text is not null
      and candidates.deleted_at is null and candidates.anonymized_at is null
      and candidates.search_text is distinct from ${SEARCH_TEXT}
    returning candidates.id
  `);
  return updated + rewritten.length;
}
