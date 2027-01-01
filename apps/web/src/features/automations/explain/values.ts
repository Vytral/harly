import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { db, jobs, jobStages, member, user } from "@harly/db";

import { jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Stage, member and job ids read as their names; anything else stays as it is. */
export async function loadNames(actor: WorkspaceSearchActor, values: unknown[]): Promise<Map<string, string>> {
  const ids = [...new Set(values.flat().filter((value): value is string => typeof value === "string" && value.length > 0))];
  const names = new Map<string, string>();
  if (ids.length === 0) return names;
  const uuids = ids.filter((id) => UUID.test(id));
  const [stages, jobRows, members] = await Promise.all([
    uuids.length
      ? db
          .select({ id: jobStages.id, name: jobStages.name })
          .from(jobStages)
          .innerJoin(jobs, eq(jobs.id, jobStages.jobId))
          .where(and(eq(jobStages.workspaceId, actor.workspaceId), inArray(jobStages.id, uuids), jobScopeSql(actor)))
      : [],
    uuids.length
      ? db
          .select({ id: jobs.id, name: jobs.title })
          .from(jobs)
          .where(and(eq(jobs.workspaceId, actor.workspaceId), inArray(jobs.id, uuids), jobScopeSql(actor)))
      : [],
    db
      .select({ id: user.id, name: user.name })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, actor.workspaceId), inArray(member.userId, ids))),
  ]);
  for (const row of [...stages, ...jobRows, ...members]) names.set(row.id, row.name);
  return names;
}

export function display(value: unknown, names?: Map<string, string>): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map((item) => display(item, names)).join(", ");
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") return JSON.stringify(value);
  const text = String(value);
  const named = names?.get(text) ?? text;
  return named.length > 500 ? `${named.slice(0, 500)}…` : named;
}
