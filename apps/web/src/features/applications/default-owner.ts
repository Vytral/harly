import "server-only";

import { and, eq } from "drizzle-orm";

import { db, jobHiringTeam } from "@harly/db";

import type { ApplicationChannel } from "./create-application";

type Executor = Pick<typeof db, "select">;

/**
 * Who owns a new application. The job's recruiter when its hiring team has
 * exactly one; otherwise, for an application a person adds by hand, that
 * person; otherwise nobody (a candidate applying through the career page on a
 * job with no single recruiter stays unassigned until someone claims it).
 */
export async function resolveDefaultApplicationOwner(
  executor: Executor,
  input: {
    workspaceId: string;
    jobId: string;
    channel: ApplicationChannel;
    actorUserId?: string | null;
  },
): Promise<string | null> {
  const recruiters = await executor
    .select({ userId: jobHiringTeam.userId })
    .from(jobHiringTeam)
    .where(
      and(
        eq(jobHiringTeam.workspaceId, input.workspaceId),
        eq(jobHiringTeam.jobId, input.jobId),
        eq(jobHiringTeam.role, "recruiter"),
      ),
    )
    .limit(2);
  if (recruiters.length === 1) return recruiters[0]!.userId;
  if (recruiters.length === 0 && input.channel === "manual") {
    return input.actorUserId ?? null;
  }
  return null;
}
