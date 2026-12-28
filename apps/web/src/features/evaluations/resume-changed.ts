import "server-only";

import { sql } from "drizzle-orm";

import { db } from "@harly/db";

/**
 * The applications whose evaluation was recorded before the person's latest
 * resume arrived, so a re-run would read something else. A mark only: the score
 * stays, or anybody could clear their own by uploading a file.
 */
export async function resumeChangedSince(
  workspaceId: string,
  applicationIds: readonly string[],
): Promise<Set<string>> {
  if (applicationIds.length === 0) return new Set();
  const ids = sql.join(applicationIds.map((id) => sql`${id}::uuid`), sql`, `);
  // The same bytes sent again are not a new resume.
  const rows = (await db.execute(sql`
    select e.application_id as id
    from ai_evaluations e
    cross join lateral (
      select f.created_at, f.content_hash from candidate_files f
      where f.workspace_id = e.workspace_id and f.candidate_id = e.candidate_id
      order by f.created_at desc, f.id desc limit 1
    ) latest
    where e.workspace_id = ${workspaceId} and e.application_id in (${ids})
      and latest.created_at > e.updated_at
      and not exists (
        select 1 from candidate_files o
        where o.workspace_id = e.workspace_id and o.candidate_id = e.candidate_id
          and o.content_hash = latest.content_hash and o.created_at <= e.updated_at
      )
  `)) as unknown as { id: string }[];
  return new Set(rows.map((row) => row.id));
}
