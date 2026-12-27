import "server-only";

import { sql } from "drizzle-orm";

import { db } from "@harly/db";

import { actorHasPermission, jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";

import { TRIGGER_ENTRIES } from "../catalog/generated/triggers";
import { countRowsSql, dueRowsSql, toDueRow, type DueQuery } from "./sources";

export const PREVIEW_DAYS = 7;
const SAMPLE_SIZE = 5;

export type TimePreview = {
  /** Already past the moment: publishing does not act on these. */
  passed: number;
  /** Comes due within the next days. */
  upcoming: number;
  next: Array<{ candidateName: string; jobTitle: string; dueAt: string }>;
};

/**
 * What a time trigger would look at, without creating anything. Only records
 * the person may open are counted.
 */
export async function previewTimeTrigger(
  actor: WorkspaceSearchActor,
  trigger: { event: string; filter?: Record<string, unknown> },
  options: { now?: Date; database?: typeof db } = {},
): Promise<TimePreview | null> {
  const schedule = TRIGGER_ENTRIES.get(trigger.event)?.schedule;
  if (!schedule || !actorHasPermission(actor, "candidates:view")) return null;
  const database = options.database ?? db;
  const now = options.now ?? new Date();
  const scope = jobScopeSql(actor);
  const query: DueQuery = {
    workspaceId: actor.workspaceId,
    trigger: trigger.event,
    schedule,
    filter: trigger.filter ?? {},
    from: null,
    until: now,
    now,
    where: scope && sql`and ${scope}`,
  };
  const ahead: DueQuery = { ...query, from: now, until: new Date(now.getTime() + PREVIEW_DAYS * 86_400_000) };
  const [passedQuery, upcomingQuery, nextQuery] = [countRowsSql(query), countRowsSql(ahead), dueRowsSql(ahead, SAMPLE_SIZE)];
  if (!passedQuery || !upcomingQuery || !nextQuery) return null;

  const count = async (statement: typeof passedQuery) =>
    Number(((await database.execute(statement)) as unknown as Array<{ total: number }>)[0]?.total ?? 0);
  const [passed, upcoming, rows] = await Promise.all([
    count(passedQuery),
    count(upcomingQuery),
    database.execute(nextQuery) as unknown as Promise<Record<string, unknown>[]>,
  ]);
  const due = rows.map(toDueRow);
  const names = due.length
    ? ((await database.execute(sql`
        select a.id, trim(c.first_name || ' ' || c.last_name) as name, j.title
        from applications a
        join candidates c on c.id = a.candidate_id
        join jobs j on j.id = a.job_id
        where a.workspace_id = ${actor.workspaceId}
          and a.id in (${sql.join(due.map((row) => sql`${row.applicationId}::uuid`), sql`, `)})
      `)) as unknown as Array<{ id: string; name: string; title: string }>)
    : [];
  const byId = new Map(names.map((row) => [row.id, row]));
  return {
    passed,
    upcoming,
    next: due.map((row) => ({
      candidateName: byId.get(row.applicationId)?.name ?? "",
      jobTitle: byId.get(row.applicationId)?.title ?? "",
      dueAt: row.due.toISOString(),
    })),
  };
}
