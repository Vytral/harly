import "server-only";

import { and, asc, count, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import { applications, candidates, db, jobs } from "@harly/db";

import { applicantSql } from "@/features/applications/imported";
import { departmentKey } from "@/features/jobs/department";
import type { JobFilter } from "@/features/jobs/list-filter";
import { jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePermission } from "@/features/workspaces/permissions-server";

export const JOB_PAGE_SIZE = 50;

export type JobRow = {
  id: string;
  title: string;
  slug: string;
  department: string | null;
  location: string | null;
  employmentType: string;
  workplaceType: string;
  status: "draft" | "open" | "closed";
  applicants: number;
  activeApplicants: number;
  hiredApplicants: number;
  newApplicants: number;
  openings: number;
  createdAt: Date;
};

export type JobPage = {
  rows: JobRow[];
  /** Every job matching the filter, loaded or not. */
  total: number;
  nextCursor: string | null;
};

const cursorSchema = z.tuple([
  /** The sort key when it is not the creation date: a title or a count. */
  z.union([z.string(), z.number().int(), z.null()]),
  z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  // Any id the column holds, not only RFC 4122 ones.
  z.guid(),
]);

const listed = (actor: WorkspaceSearchActor) => [
  eq(jobs.workspaceId, actor.workspaceId),
  isNull(jobs.deletedAt),
  jobScopeSql(actor),
];

const likePattern = (value: string) => `%${value.replace(/[\\%_]/g, "\\$&")}%`;

async function filterSql(actor: WorkspaceSearchActor, filter: JobFilter) {
  const conditions: (SQL | undefined)[] = listed(actor);
  if (filter.q) {
    conditions.push(
      sql`lower(concat_ws(' ', nullif(${jobs.title}, ''), nullif(${jobs.department}, ''), nullif(${jobs.location}, ''))) like ${likePattern(filter.q.toLowerCase())}`,
    );
  }
  if (filter.status) conditions.push(eq(jobs.status, filter.status));
  if (filter.type) conditions.push(eq(jobs.employmentType, filter.type));
  if (filter.workplace) conditions.push(eq(jobs.workplaceType, filter.workplace));
  if (filter.dept) {
    // "Engineering" and "engineering" are one department (`departmentKey`).
    const key = departmentKey(filter.dept);
    const spellings = await db
      .selectDistinct({ value: jobs.department })
      .from(jobs)
      .where(and(...listed(actor), isNotNull(jobs.department)));
    const same = spellings.flatMap(({ value }) => (value !== null && departmentKey(value) === key ? [value] : []));
    conditions.push(same.length ? inArray(jobs.department, same) : sql`false`);
  }
  return conditions;
}

/** Applications of people who are not in the trash, as the pipeline counts them. */
const liveApplication = (workspaceId: string) =>
  and(
    eq(applications.workspaceId, workspaceId),
    eq(candidates.id, applications.candidateId),
    eq(candidates.workspaceId, workspaceId),
    isNull(candidates.deletedAt),
  );

/**
 * One page of the jobs the caller's role scope allows, with per-job counts. The
 * next page starts after the last job of this one.
 */
export async function listJobsPage(
  filter: JobFilter,
  { cursor, limit = JOB_PAGE_SIZE }: { cursor?: string; limit?: number } = {},
): Promise<JobPage> {
  await requirePermission("jobs:view");
  const actor = await resolveSearchActor();
  const conditions = await filterSql(actor, filter);

  // How many people ever applied, only when the list is ordered by it.
  const applied = db
    .select({ jobId: applications.jobId, total: count().as("applied_total") })
    .from(applications)
    .innerJoin(candidates, liveApplication(actor.workspaceId))
    .where(eq(applications.workspaceId, actor.workspaceId))
    .groupBy(applications.jobId)
    .as("applied");
  const applicants = sql<number>`coalesce(${applied.total}, 0)::int`;

  // Keeps the microseconds a JS Date would drop, for the cursor.
  const createdAt = sql<string>`to_char((${jobs.createdAt}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  // The collation orders titles as `localeCompare` does in a browser.
  const title = sql<string>`${jobs.title} collate "und-x-icu"`;

  const ascending = filter.sort === "oldest";
  const primary = filter.sort === "title" ? title : filter.sort === "applicants" ? applicants : null;

  let after: SQL | undefined;
  if (cursor) {
    const [value, at, id] = cursorSchema.parse(JSON.parse(cursor));
    const position = sql`(${jobs.createdAt}, ${jobs.id})`;
    const last = sql`(${at}::timestamptz, ${id}::uuid)`;
    const later = ascending ? sql`${position} > ${last}` : sql`${position} < ${last}`;
    if (filter.sort === "title") {
      after = sql`(${title} > ${value} or (${jobs.title} = ${value} and ${later}))`;
    } else if (filter.sort === "applicants") {
      after = sql`(${applicants} < ${value} or (${applicants} = ${value} and ${later}))`;
    } else {
      after = later;
    }
  }

  const order = [
    ...(filter.sort === "title" ? [asc(title)] : []),
    ...(filter.sort === "applicants" ? [desc(applicants)] : []),
    ...(ascending ? [asc(jobs.createdAt), asc(jobs.id)] : [desc(jobs.createdAt), desc(jobs.id)]),
  ];

  const keys = db
    .select({
      id: jobs.id,
      key: (primary ?? sql<null>`null`).as("sort_key"),
      at: createdAt,
    })
    .from(jobs)
    .$dynamic();
  if (filter.sort === "applicants") keys.leftJoin(applied, eq(applied.jobId, jobs.id));

  const [found, [counted]] = await Promise.all([
    keys
      .where(and(...conditions, after))
      .orderBy(...order)
      .limit(limit + 1),
    db.select({ total: count() }).from(jobs).where(and(...conditions)),
  ]);

  const page = found.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: await withCounts(actor, page.map((row) => row.id)),
    total: counted?.total ?? 0,
    nextCursor: found.length > limit && last ? JSON.stringify([last.key, last.at, last.id]) : null,
  };
}

/** Exactly these jobs, in this order. */
async function withCounts(actor: WorkspaceSearchActor, ids: string[]): Promise<JobRow[]> {
  if (ids.length === 0) return [];
  // Bind as ISO string: the raw sql template cannot take a JS Date here.
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const rows = await db
    .select({
      id: jobs.id,
      title: jobs.title,
      slug: jobs.slug,
      department: jobs.department,
      location: jobs.location,
      employmentType: jobs.employmentType,
      workplaceType: jobs.workplaceType,
      status: jobs.status,
      createdAt: jobs.createdAt,
      openings: jobs.openings,
      applicants: sql<number>`count(${candidates.id})::int`,
      activeApplicants: sql<number>`count(${candidates.id}) filter (where ${applications.status} = 'active')::int`,
      hiredApplicants: sql<number>`count(${candidates.id}) filter (where ${applications.status} = 'hired')::int`,
      newApplicants: sql<number>`count(${candidates.id}) filter (where ${applications.appliedAt} >= ${weekAgo}::timestamptz and ${applicantSql()})::int`,
    })
    .from(jobs)
    .leftJoin(applications, and(eq(applications.workspaceId, actor.workspaceId), eq(applications.jobId, jobs.id)))
    .leftJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, actor.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .where(and(...listed(actor), inArray(jobs.id, ids)))
    .groupBy(jobs.id);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

export type JobsSummary = {
  draft: number;
  open: number;
  closed: number;
  applicants: number;
  newApplicants: number;
};

/** The figures above the list: every job the caller can see, whatever the filter. */
export async function getJobsSummary(): Promise<JobsSummary> {
  await requirePermission("jobs:view");
  const actor = await resolveSearchActor();
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const [statuses, [applied]] = await Promise.all([
    db
      .select({ status: jobs.status, total: count() })
      .from(jobs)
      .where(and(...listed(actor)))
      .groupBy(jobs.status),
    db
      .select({
        applicants: sql<number>`count(*)::int`,
        newApplicants: sql<number>`count(*) filter (where ${applications.appliedAt} >= ${weekAgo}::timestamptz and ${applicantSql()})::int`,
      })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .innerJoin(candidates, liveApplication(actor.workspaceId))
      .where(and(...listed(actor))),
  ]);
  const of = (status: string) => statuses.find((row) => row.status === status)?.total ?? 0;
  return {
    draft: of("draft"),
    open: of("open"),
    closed: of("closed"),
    applicants: applied?.applicants ?? 0,
    newApplicants: applied?.newApplicants ?? 0,
  };
}
