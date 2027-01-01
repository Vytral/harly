import "server-only";

import { and, count, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";

import { db, candidates, jobs, tasks, user as authUsers } from "@harly/db";

import {
  actorHasPermission,
  isUnrestrictedScope,
  taskScopeSql,
  type WorkspaceSearchActor,
} from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { getTranslations } from "@/i18n/server";

import { baseQuery, toItem } from "./data";
import {
  TASK_GROUPS,
  TASK_PAGE_SIZE,
  type TaskGroup,
  type TaskLayout,
  type TaskSummary,
} from "./paged-shared";
import { currentTaskDateKey, type TaskItem } from "./shared";
import type { TaskFilter } from "./url-filters";

/**
 * Tasks filtered, grouped, counted and paged by the database. A group is one
 * section of the list (how soon it is due) or one column of the board (its
 * status); inside a group the order is priority, due date, newest first, and
 * the next page starts after the last row's place in that order.
 */

const MAX_LIMIT = 500;

type Database = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * A limited job scope is a set of hashed subqueries the planner prices far above
 * what they cost, so it compiles the statement: a quarter of a second to save a
 * few milliseconds.
 */
const scopedRead = <T>(
  actor: WorkspaceSearchActor,
  read: (database: Database | typeof db) => Promise<T>,
): Promise<T> =>
  isUnrestrictedScope(actor.scope)
    ? read(db)
    : db.transaction(async (tx) => {
        await tx.execute(sql`set local jit = off`);
        return read(tx);
      });

const open = sql`${tasks.status} in ('pending', 'in_progress')`;
const priorityRank = sql<number>`(case ${tasks.priority} when 'urgent' then 0 when 'high' then 1 when 'medium' then 2 when 'low' then 3 else 4 end)`;
const dueKey = sql`coalesce(${tasks.dueDate}, 'infinity'::timestamptz)`;
const exact = (column: SQL) =>
  sql<string>`to_char((${column}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** The instant a calendar day starts, `days` after `today`. Due dates are stored at UTC midnight. */
function dayStart(today: string, days = 0): SQL {
  const date = new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000);
  return sql`${date.toISOString()}::timestamptz`;
}

function urgencySql(today: string): SQL<string> {
  return sql<string>`(case
    when ${tasks.status} = 'completed' then 'completed'
    when ${tasks.status} = 'canceled' then 'canceled'
    when ${tasks.dueDate} is null then 'none'
    when ${tasks.dueDate} < ${dayStart(today)} then 'overdue'
    when ${tasks.dueDate} < ${dayStart(today, 1)} then 'today'
    when ${tasks.dueDate} < ${dayStart(today, 7)} then 'week'
    else 'later' end)`;
}

const groupSql = (layout: TaskLayout, today: string) =>
  layout === "board" ? sql<string>`${tasks.status}` : urgencySql(today);

function dueSql(value: TaskFilter["due"][number], today: string): SQL {
  switch (value) {
    case "overdue":
      return sql`(${open} and ${tasks.dueDate} < ${dayStart(today)})`;
    case "today":
      return sql`(${open} and ${tasks.dueDate} >= ${dayStart(today)} and ${tasks.dueDate} < ${dayStart(today, 1)})`;
    case "due":
      return sql`${tasks.dueDate} is not null`;
    case "no_due":
      return sql`${tasks.dueDate} is null`;
  }
}

function textSql(q: string): SQL {
  const pattern = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  return or(
    sql`${tasks.title} ilike ${pattern}`,
    sql`(${candidates.firstName} || ' ' || ${candidates.lastName}) ilike ${pattern}`,
    sql`${jobs.title} ilike ${pattern}`,
    sql`${authUsers.name} ilike ${pattern}`,
  )!;
}

/** A follow-up is about a person: it goes with them when they are trashed or anonymized. */
const personStillThere = sql`(${tasks.kind} is distinct from 'follow_up' or not exists (select 1 from ${candidates} where ${candidates.id} = ${tasks.candidateId} and (${candidates.deletedAt} is not null or ${candidates.anonymizedAt} is not null)))`;

export function taskListWhere(actor: WorkspaceSearchActor, filter: TaskFilter, today: string): SQL {
  const owners = filter.owner.map((value) => (value === "me" ? actor.userId : value));
  const followUp = filter.kind.includes("follow_up");
  const ordinary = filter.kind.includes("task");
  return and(
    eq(tasks.workspaceId, actor.workspaceId),
    isNull(tasks.deletedAt),
    taskScopeSql(actor),
    personStillThere,
    owners.length ? inArray(tasks.ownerId, owners) : undefined,
    filter.priority.length ? inArray(tasks.priority, filter.priority) : undefined,
    filter.status.length ? inArray(tasks.status, filter.status) : undefined,
    filter.due.length ? or(...filter.due.map((value) => dueSql(value, today))) : undefined,
    followUp === ordinary
      ? undefined
      : followUp
        ? sql`${tasks.kind} = 'follow_up'`
        : sql`${tasks.kind} is distinct from 'follow_up'`,
    filter.q ? textSql(filter.q) : undefined,
  )!;
}

/** How many tasks the list holds under these filters (no text search). */
export async function countTasks(
  actor: WorkspaceSearchActor,
  filter: TaskFilter,
  today: string,
  database: Database | typeof db = db,
): Promise<number> {
  if (!actorHasPermission(actor, "tasks:read")) return 0;
  const [row] = await database
    .select({ value: count() })
    .from(tasks)
    .where(taskListWhere(actor, { ...filter, q: "" }, today));
  return row?.value ?? 0;
}

/** The position and group of every task that passes; joins only to match text. */
function ranked(filter: TaskFilter, group: SQL<string>, condition: SQL) {
  const query = db
    .select({
      id: tasks.id,
      grp: group.as("grp"),
      rank: priorityRank.as("rank"),
      due: sql`${dueKey}`.as("due"),
      createdAt: sql`${tasks.createdAt}`.as("created"),
    })
    .from(tasks)
    .$dynamic();
  if (filter.q) {
    query
      .innerJoin(authUsers, eq(authUsers.id, tasks.ownerId))
      .leftJoin(
        candidates,
        and(
          eq(candidates.id, tasks.candidateId),
          eq(candidates.workspaceId, tasks.workspaceId),
          isNull(candidates.deletedAt),
        ),
      )
      .leftJoin(
        jobs,
        and(eq(jobs.id, tasks.jobId), eq(jobs.workspaceId, tasks.workspaceId), isNull(jobs.deletedAt)),
      );
  }
  return query.where(condition);
}

type Position = { id: string; grp: string; rank: number; due: string | null; created: string };
type Cursor = Pick<Position, "rank" | "due" | "created" | "id">;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

const encode = ({ rank, due, created, id }: Cursor) =>
  Buffer.from(JSON.stringify([rank, due, created, id]), "utf8").toString("base64url");

function decode(raw: string): Cursor {
  const value: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  const [rank, due, created, id] = Array.isArray(value) ? value : [];
  if (
    !Number.isInteger(rank) ||
    !(due === null || (typeof due === "string" && TIMESTAMP.test(due))) ||
    typeof created !== "string" ||
    !TIMESTAMP.test(created) ||
    typeof id !== "string" ||
    !UUID.test(id)
  ) {
    throw new Error("Invalid task cursor");
  }
  return { rank: rank as number, due, created, id };
}

/** The page's positions of one query over `ranked`, cut per group at `limit` + 1. */
async function positions(
  actor: WorkspaceSearchActor,
  source: ReturnType<typeof ranked>,
  limit: number,
  after?: Cursor,
): Promise<(Position & { total: number })[]> {
  const cursor = after
    ? (() => {
        const due = after.due === null ? sql`'infinity'::timestamptz` : sql`${after.due}::timestamptz`;
        return sql`where (r.rank, r.due) > (${after.rank}, ${due}) or ((r.rank, r.due) = (${after.rank}, ${due}) and (r.created < ${after.created}::timestamptz or (r.created = ${after.created}::timestamptz and r.id > ${after.id}::uuid)))`;
      })()
    : sql``;
  const statement = sql`
    select id, grp, rank,
      case when due = 'infinity' then null else ${exact(sql`due`)} end as due,
      ${exact(sql`created`)} as created, total
    from (
      select r.*, row_number() over w as position, count(*) over (partition by r.grp) as total
      from (${source}) r ${cursor}
      window w as (partition by r.grp order by r.rank, r.due, r.created desc, r.id)
    ) numbered
    where position <= ${limit + 1}
    order by grp, position
  `;
  const rows = await scopedRead(actor, (database) => database.execute<Position & { total: number }>(statement));
  return [...rows].map((row) => ({ ...row, rank: Number(row.rank), total: Number(row.total) }));
}

async function hydrate(ids: string[]): Promise<Map<string, TaskItem>> {
  if (ids.length === 0) return new Map();
  const [rows, t] = await Promise.all([
    baseQuery().where(inArray(tasks.id, ids)),
    getTranslations("server.tasks.data"),
  ]);
  return new Map(rows.map((row) => [row.id, toItem(row, t("unknownOwner"))]));
}

function toGroup(
  key: string,
  rows: Position[],
  total: number,
  limit: number,
  items: Map<string, TaskItem>,
): TaskGroup {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    key,
    total,
    items: page.flatMap((row) => items.get(row.id) ?? []),
    nextCursor: rows.length > limit && last ? encode(last) : null,
  };
}

async function reader(): Promise<WorkspaceSearchActor> {
  await requirePermission("tasks:read");
  return resolveSearchActor();
}

/** The first rows of every group that has any, with each group's total. */
export async function listTaskGroups(
  filter: TaskFilter,
  { layout, today = currentTaskDateKey(), limit = TASK_PAGE_SIZE }: {
    layout: TaskLayout;
    today?: string;
    limit?: number;
  },
): Promise<TaskGroup[]> {
  const actor = await reader();
  const rows = await positions(
    actor,
    ranked(filter, groupSql(layout, today), taskListWhere(actor, filter, today)),
    limit,
  );
  const byGroup = Map.groupBy(rows, (row) => row.grp);
  const items = await hydrate([...byGroup.values()].flatMap((group) => group.slice(0, limit).map((row) => row.id)));
  return TASK_GROUPS[layout].flatMap((key) => {
    const group = byGroup.get(key);
    return group ? [toGroup(key, group, group[0]!.total, limit, items)] : [];
  });
}

/** The next rows of one group; `cursor` omitted reads it again from the top. */
export async function loadTaskGroup(
  filter: TaskFilter,
  options: {
    layout: TaskLayout;
    group: string;
    cursor?: string;
    today?: string;
    limit?: number;
  },
): Promise<Omit<TaskGroup, "total">> {
  const { layout, group, today = currentTaskDateKey() } = options;
  const limit = Math.min(Math.max(options.limit ?? TASK_PAGE_SIZE, 1), MAX_LIMIT);
  const actor = await reader();
  const condition = and(
    taskListWhere(actor, filter, today),
    sql`${groupSql(layout, today)} = ${group}`,
  )!;
  const rows = await positions(
    actor,
    ranked(filter, groupSql(layout, today), condition),
    limit,
    options.cursor ? decode(options.cursor) : undefined,
  );
  const items = await hydrate(rows.slice(0, limit).map((row) => row.id));
  const page = toGroup(group, rows, 0, limit, items);
  return { key: page.key, items: page.items, nextCursor: page.nextCursor };
}

/** Open, overdue and done across everything the viewer can see, whatever is filtered. */
export async function getTaskSummary(today = currentTaskDateKey()): Promise<TaskSummary> {
  const actor = await reader();
  const [row] = await scopedRead(actor, (database) => database
    .select({
      open: sql<number>`count(*) filter (where ${open})::int`,
      overdue: sql<number>`count(*) filter (where ${open} and ${tasks.dueDate} < ${dayStart(today)})::int`,
      done: sql<number>`count(*) filter (where ${tasks.status} = 'completed')::int`,
      total: count(),
    })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, actor.workspaceId), isNull(tasks.deletedAt), taskScopeSql(actor))));
  return { open: Number(row!.open), overdue: Number(row!.overdue), done: Number(row!.done) };
}
