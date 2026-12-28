import "server-only";

import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";

import { applications, candidates, db, jobStages, jobs } from "@harly/db";

import type { CandidateFilter, CandidateSort } from "@/features/filters/candidate-filter";
import {
  applicationJoins,
  applicationWhere,
  candidateFilterSql,
} from "@/features/filters/candidate-sql";
import { decodeCursor, encodeCursor } from "@/features/filters/cursor";
import {
  candidateFilterFields,
  type CandidateFilterField,
} from "@/features/filters/field-registry";
import { actorHasPermission, type WorkspaceSearchActor } from "@/features/search/scope";

/**
 * Ordered, paged reads of a filtered candidate list. Pages are keyset: the
 * next one starts after the last row's sort value and id, so ties and rows
 * added or removed meanwhile neither skip nor repeat a row whose sort value
 * did not change.
 */

/** Totals above this are reported as capped ("1,000+"). */
export const COUNT_CAP = 1000;
/** Rows touched since the first page, fetched again with each later page. */
const MOVED_LIMIT = 100;

/** Latest application per candidate that passes the filter, inside scope. */
export function latestMatchingApplication(
  actor: WorkspaceSearchActor,
  filter: CandidateFilter,
  name: string,
  candidateIds?: string[],
  registry: readonly CandidateFilterField[] = candidateFilterFields,
) {
  const joins = applicationJoins(actor);
  return db
    .selectDistinctOn([applications.candidateId], {
      id: applications.id,
      candidateId: applications.candidateId,
      appliedAt: applications.appliedAt,
    })
    .from(applications)
    .innerJoin(jobs, joins.jobs)
    .leftJoin(jobStages, joins.jobStages)
    .where(
      and(
        applicationWhere(actor, filter, registry),
        candidateIds ? inArray(applications.candidateId, candidateIds) : undefined,
      ),
    )
    .orderBy(asc(applications.candidateId), desc(applications.appliedAt), desc(applications.id))
    .as(name);
}

/** Text form of a timestamp that keeps the microseconds a JS Date would drop. */
const exact = (value: SQL) =>
  sql<string | null>`to_char((${value}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/**
 * What "most recent" sorts by. While the backfill has not reached every row,
 * a missing value is computed exactly as the backfill will store it, so the
 * order does not change under a reader as it progresses. Once nothing is
 * missing this is the bare column, which the activity index serves.
 */
async function activityKey(workspaceId: string): Promise<SQL> {
  const [missing] = await db
    .select({ id: candidates.id })
    .from(candidates)
    .where(
      and(
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.lastActivityAt),
      ),
    )
    .limit(1);
  if (!missing) return sql`${candidates.lastActivityAt}`;
  return sql`coalesce(${candidates.lastActivityAt}, greatest(${candidates.updatedAt}, (select max(a.applied_at) from ${applications} a where a.candidate_id = ${candidates.id} and a.workspace_id = ${workspaceId})))`;
}

type Ordering = {
  order: SQL[];
  /** Selected with each row, to build the cursor. */
  key: SQL<string | null>[];
  /** Rows strictly after the cursor. */
  after(key: (string | null)[], id: string): SQL;
  /** Rows whose sort value is newer than `since`, for orders an update can change. */
  movedSince?: (since: string) => SQL;
  latest?: ReturnType<typeof latestMatchingApplication>;
};

export async function candidateOrdering(
  actor: WorkspaceSearchActor,
  filter: CandidateFilter,
  registry: readonly CandidateFilterField[] = candidateFilterFields,
): Promise<Ordering> {
  const sort: CandidateSort = filter.sort ?? "recent";
  if (sort === "name") {
    return {
      order: [asc(candidates.lastName), asc(candidates.firstName), asc(candidates.id)],
      key: [sql<string>`${candidates.lastName}`, sql<string>`${candidates.firstName}`],
      after: ([last, first], id) =>
        sql`(${candidates.lastName}, ${candidates.firstName}, ${candidates.id}) > (${last}, ${first}, ${id}::uuid)`,
    };
  }
  if (sort === "oldest") {
    const latest = latestMatchingApplication(actor, filter, "oldest_application", undefined, registry);
    const applied = sql`${latest.appliedAt}`;
    return {
      latest,
      order: [sql`${applied} asc nulls last`, asc(candidates.id)],
      key: [exact(applied)],
      after: ([value], id) =>
        value === null
          ? sql`(${applied} is null and ${candidates.id} > ${id}::uuid)`
          : sql`(${applied} > ${value}::timestamptz or (${applied} = ${value}::timestamptz and ${candidates.id} > ${id}::uuid) or ${applied} is null)`,
    };
  }
  const column = sort === "modified" ? sql`${candidates.updatedAt}` : await activityKey(actor.workspaceId);
  // Each spelled as its index is: `updated_at` is never null and read backwards.
  const order =
    sort === "modified"
      ? [sql`${column} desc`, desc(candidates.id)]
      : [sql`${column} desc nulls last`, sql`${candidates.id} desc nulls last`];
  return {
    order,
    key: [exact(column)],
    after: ([value], id) => sql`(${column}, ${candidates.id}) < (${value}::timestamptz, ${id}::uuid)`,
    movedSince: (since) => sql`${column} > ${since}::timestamptz`,
  };
}

async function selectRows(
  ordering: Ordering,
  where: SQL[],
  options: { limit: number; offset?: number },
) {
  const query = db
    .select({
      id: candidates.id,
      k0: ordering.key[0]!,
      k1: ordering.key[1] ?? sql<string | null>`null`,
    })
    .from(candidates)
    .$dynamic();
  if (ordering.latest) {
    query.leftJoin(ordering.latest, eq(ordering.latest.candidateId, candidates.id));
  }
  return query
    .where(and(...where))
    .orderBy(...ordering.order)
    .limit(options.limit)
    .offset(options.offset ?? 0);
}

export type CandidateTotal = { value: number; capped: boolean };

type Database = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

async function countMatching(
  where: SQL[],
  cap: number | null,
  database: Database = db,
): Promise<CandidateTotal> {
  const matching = database.select({ id: candidates.id }).from(candidates).where(and(...where));
  const rows = database
    .select({ value: sql<number>`count(*)::int` })
    .from((cap === null ? matching : matching.limit(cap + 1)).as("matching"));
  const [row] = await rows;
  const value = Number(row?.value ?? 0);
  return cap !== null && value > cap ? { value: cap, capped: true } : { value, capped: false };
}

/** The total the directory shows for a filter, capped as it shows it. */
export async function countCandidates(
  actor: WorkspaceSearchActor,
  filter: CandidateFilter,
  database: Database = db,
): Promise<CandidateTotal> {
  if (!actorHasPermission(actor, "candidates:view")) return { value: 0, capped: false };
  return countMatching(candidateFilterSql(actor, filter), COUNT_CAP, database);
}

export type CandidateIdPage = {
  ids: string[];
  /** Touched since the first page and not after the cursor; may repeat earlier rows. */
  movedIds: string[];
  nextCursor: string | null;
  total: CandidateTotal;
};

/**
 * One page of matching candidate ids in list order. `offset` pages are for
 * callers with a positional contract (MCP, export); screens use `cursor`.
 * Without `candidates:view` the list is empty.
 */
export async function listCandidatePage(
  actor: WorkspaceSearchActor,
  filter: CandidateFilter,
  options: {
    limit: number;
    cursor?: string | null;
    offset?: number;
    /** `capped` stops counting at {@link COUNT_CAP}. */
    count?: "capped" | "exact";
    registry?: readonly CandidateFilterField[];
    /** Predicates over `candidates` of a caller with parameters of its own. */
    extra?: SQL[];
  },
): Promise<CandidateIdPage> {
  if (!actorHasPermission(actor, "candidates:view")) {
    return { ids: [], movedIds: [], nextCursor: null, total: { value: 0, capped: false } };
  }
  const registry = options.registry ?? candidateFilterFields;
  const sort = filter.sort ?? "recent";
  const where = [...candidateFilterSql(actor, filter, registry), ...(options.extra ?? [])];
  const cursor = options.cursor ? decodeCursor(options.cursor, sort) : null;
  const ordering = await candidateOrdering(actor, filter, registry);

  let since = cursor?.since;
  if (!since) {
    // A few seconds early: a change stamped just before this read may commit after it.
    const [now] = await db.execute<{ since: string }>(
      sql`select ${exact(sql`now() - interval '5 seconds'`)} as since`,
    );
    since = now!.since;
  }

  const [rows, total, moved] = await Promise.all([
    selectRows(ordering, cursor ? [...where, ordering.after(cursor.key, cursor.id)] : where, {
      limit: options.limit + 1,
      offset: options.offset,
    }),
    countMatching(where, options.count === "exact" ? null : COUNT_CAP),
    cursor && ordering.movedSince
      ? selectRows(ordering, [...where, ordering.movedSince(cursor.since)], { limit: MOVED_LIMIT })
      : Promise.resolve([]),
  ]);

  const page = rows.slice(0, options.limit);
  const last = page.at(-1);
  const inPage = new Set(page.map((row) => row.id));
  return {
    ids: page.map((row) => row.id),
    movedIds: moved.map((row) => row.id).filter((id) => !inPage.has(id)),
    total,
    nextCursor:
      rows.length > options.limit && last
        ? encodeCursor({
            sort,
            key: sort === "name" ? [last.k0, last.k1] : [last.k0],
            id: last.id,
            since,
          })
        : null,
  };
}

/**
 * Matching candidates in list order with the application each one stands for,
 * read in one statement so concurrent changes cannot skip or repeat anyone.
 */
export async function listCandidateIds(
  actor: WorkspaceSearchActor,
  filter: CandidateFilter,
  { max, registry = candidateFilterFields }: { max: number; registry?: readonly CandidateFilterField[] },
): Promise<{ candidateId: string; applicationId: string | null }[]> {
  if (!actorHasPermission(actor, "candidates:view")) return [];
  const ordering = await candidateOrdering(actor, filter, registry);
  const rows = await selectRows(ordering, candidateFilterSql(actor, filter, registry), { limit: max });
  const ids = rows.map((row) => row.id);
  if (ids.length === 0) return [];
  const latest = latestMatchingApplication(actor, filter, "selected_application", ids, registry);
  const found = await db.select({ candidateId: latest.candidateId, id: latest.id }).from(latest);
  const byCandidate = new Map(found.map((row) => [row.candidateId, row.id]));
  return ids.map((candidateId) => ({ candidateId, applicationId: byCandidate.get(candidateId) ?? null }));
}
