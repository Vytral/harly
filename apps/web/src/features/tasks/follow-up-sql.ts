import "server-only";

import { sql, type AnyColumn, type SQL } from "drizzle-orm";

import {
  applications,
  member,
  notificationPreferences,
  tasks,
  user,
  workspaceSettings,
} from "@harly/db";

/** Task statuses in which a follow-up is still waiting. */
export const OPEN_FOLLOW_UP_STATUSES: ["pending", "in_progress"] = ["pending", "in_progress"];

/**
 * A correlated column must keep its table: Drizzle drops it in a single-table
 * select list, where the subqueries below would then read their own `id`.
 */
const outer = (value: AnyColumn | string): SQL =>
  typeof value === "string" ? sql`${value}` : sql`${value.table}.${sql.identifier(value.name)}`;

/**
 * The owner's time zone: their notification setting, else their profile, else
 * the workspace, else UTC. Names Postgres does not know are skipped, because
 * `at time zone` would fail the whole query on one.
 */
export function ownerTimeZoneSql(workspaceId: AnyColumn | string, ownerId: AnyColumn | string): SQL<string> {
  const workspace = outer(workspaceId);
  const owner = outer(ownerId);
  return sql<string>`coalesce((select zones.zone from (values
    (1, (select zone_preference.timezone from ${notificationPreferences} zone_preference where zone_preference.workspace_id = ${workspace} and zone_preference.user_id = ${owner})),
    (2, (select zone_user.timezone from ${user} zone_user where zone_user.id = ${owner})),
    (3, (select zone_workspace.timezone from ${workspaceSettings} zone_workspace where zone_workspace.organization_id = ${workspace}))
  ) as zones(position, zone) where zones.zone = any(array(select name from pg_timezone_names)) order by zones.position limit 1), 'UTC')`;
}

/** The date the owner's calendar shows at `at` (default: now). */
export function ownerTodaySql(
  workspaceId: AnyColumn | string,
  ownerId: AnyColumn | string,
  at?: Date,
): SQL {
  const instant = at ? sql`${at.toISOString()}::timestamptz` : sql`now()`;
  return sql`(${instant} at time zone ${ownerTimeZoneSql(workspaceId, ownerId)})::date`;
}

/** A follow-up's calendar day; due dates are stored at UTC midnight. */
export const followUpDaySql = (): SQL => sql`(${tasks.dueDate} at time zone 'UTC')::date`;

/**
 * Predicate over `applications`: somebody set a follow-up on it that is not due
 * yet, so it does not need attention. A follow-up whose owner has left, or
 * without a date, hides nothing.
 */
export function quietFollowUpSql(workspaceId: string): SQL {
  return sql`exists (select 1 from ${tasks}
    inner join ${member} on ${member.organizationId} = ${tasks.workspaceId} and ${member.userId} = ${tasks.ownerId} and ${member.status} = 'active'
    where ${tasks.workspaceId} = ${workspaceId} and ${tasks.applicationId} = ${applications.id}
      and ${tasks.kind} = 'follow_up' and ${tasks.deletedAt} is null and ${tasks.status} in ('pending', 'in_progress')
      and ${followUpDaySql()} > ${ownerTodaySql(tasks.workspaceId, tasks.ownerId)})`;
}
