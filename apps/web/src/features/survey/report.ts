import "server-only";

import { randomInt } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";

import { db, jobs } from "@harly/db";

/** No figure is ever built from fewer answers than this. */
export const SURVEY_MIN_RESPONSES = 5;

/**
 * Answers are released in cells that never change once their month is over: a
 * job's month with at least five, and per month what is left over together, if
 * that reaches five. Every figure shown, filtered or not, is a sum of whole
 * cells, so no two views differ by fewer than five answers. A month still
 * running is not shown at all.
 */
type Row = { jobId: string | null; month: string; rating: number; clarity: "yes" | "partly" | "no" | null; comment: string | null };

async function releasedRows(workspaceId: string): Promise<Row[]> {
  return (await db.execute(sql`
    with answers as materialized (
      select "job_id", "month", "rating", "clarity", "comment" from "candidate_survey_responses"
      where "workspace_id" = ${workspaceId} and "month" < date_trunc('month', now())::date
    ),
    job_cells as (
      select "job_id", "month" from answers where "job_id" is not null
      group by 1, 2 having count(*) >= ${SURVEY_MIN_RESPONSES}
    ),
    rest as (
      select a.* from answers a
      where not exists (select 1 from job_cells c where c."job_id" = a."job_id" and c."month" = a."month")
    )
    select a."job_id" as "jobId", to_char(a."month", 'YYYY-MM') as month, a."rating", a."clarity", a."comment"
      from answers a inner join job_cells c using ("job_id", "month")
    union all
    select null, to_char("month", 'YYYY-MM'), "rating", "clarity", "comment" from rest
      where "month" in (select "month" from rest group by 1 having count(*) >= ${SURVEY_MIN_RESPONSES})
  `)) as unknown as Row[];
}

export type SurveyFigures = { responses: number; averageRating: number };

export type SurveySummary = {
  minimumResponses: number;
  /** Null when there is nothing that may be shown. */
  total: (SurveyFigures & { clarity: { yes: number; partly: number; no: number } }) | null;
  byMonth: Array<SurveyFigures & { month: string }>;
  byJob: Array<SurveyFigures & { jobId: string; title: string }>;
  /** Only in the unfiltered summary, in random order and without dates. */
  comments: string[];
};

const figures = (rows: readonly Row[]): SurveyFigures => ({
  responses: rows.length,
  averageRating: Math.round((rows.reduce((sum, row) => sum + row.rating, 0) / rows.length) * 10) / 10,
});

function grouped(rows: readonly Row[], key: (row: Row) => string | null): Array<[string, Row[]]> {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const value = key(row);
    if (value === null) continue;
    const group = groups.get(value);
    if (group) group.push(row);
    else groups.set(value, [row]);
  }
  return [...groups];
}

function shuffled<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

/** For callers with `reports:read` and no limit to specific jobs. */
export async function surveySummary(
  workspaceId: string,
  filter: { jobId?: string; from?: string } = {},
): Promise<SurveySummary> {
  const rows = (await releasedRows(workspaceId)).filter(
    (row) => (!filter.jobId || row.jobId === filter.jobId) && (!filter.from || row.month >= filter.from),
  );
  const byJob = grouped(rows, (row) => row.jobId);
  const titles = new Map(
    byJob.length === 0
      ? []
      : (
          await db
            .select({ id: jobs.id, title: jobs.title })
            .from(jobs)
            .where(and(eq(jobs.workspaceId, workspaceId), inArray(jobs.id, byJob.map(([id]) => id))))
        ).map((job) => [job.id, job.title]),
  );
  const count = (value: Row["clarity"]) => rows.filter((row) => row.clarity === value).length;
  return {
    minimumResponses: SURVEY_MIN_RESPONSES,
    total: rows.length === 0 ? null : { ...figures(rows), clarity: { yes: count("yes"), partly: count("partly"), no: count("no") } },
    byMonth: grouped(rows, (row) => row.month)
      .map(([month, group]) => ({ month, ...figures(group) }))
      .sort((a, b) => a.month.localeCompare(b.month)),
    byJob: byJob
      .map(([jobId, group]) => ({ jobId, title: titles.get(jobId) ?? "", ...figures(group) }))
      .sort((a, b) => a.title.localeCompare(b.title)),
    comments:
      filter.jobId || filter.from ? [] : shuffled(rows.flatMap((row) => (row.comment ? [row.comment] : []))),
  };
}
