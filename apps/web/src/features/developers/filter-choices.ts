import "server-only";

import { and, asc, eq, isNull } from "drizzle-orm";

import { db, jobs } from "@harly/db";

import { canonicalDepartments } from "@/features/jobs/department";
import { jobScopeSql } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";

export type WebhookFilterChoices = {
  jobs: { id: string; title: string }[];
  departments: string[];
};

/** The jobs and departments the signed-in member can narrow an endpoint to. */
export async function listWebhookFilterChoices(): Promise<WebhookFilterChoices> {
  const actor = await resolveSearchActor();
  const rows = await db
    .select({ id: jobs.id, title: jobs.title, department: jobs.department })
    .from(jobs)
    .where(and(eq(jobs.workspaceId, actor.workspaceId), isNull(jobs.deletedAt), jobScopeSql(actor)))
    .orderBy(asc(jobs.title));
  return {
    jobs: rows.map(({ id, title }) => ({ id, title })),
    departments: canonicalDepartments(rows.map((row) => row.department)),
  };
}
