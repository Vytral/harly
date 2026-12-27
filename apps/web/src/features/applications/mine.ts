import "server-only";

import { and, eq, exists, isNull, or, type SQL } from "drizzle-orm";

import { applications, db, jobHiringTeam } from "@harly/db";

/**
 * "My candidates": applications I own, plus applications nobody owns yet on a
 * job whose hiring team I am on, so a new application is on its team's radar
 * until someone claims it. One predicate for the directory, the pipeline pager
 * and the Home widget; the pipeline screen mirrors it with `isMyApplication`.
 */
export function myApplicationSql(input: {
  /** A column when the caller correlates rather than knows the workspace. */
  workspaceId: string | typeof applications.workspaceId;
  userId: string;
}): SQL {
  return or(
    eq(applications.ownerId, input.userId),
    and(
      isNull(applications.ownerId),
      exists(
        db
          .select({ id: jobHiringTeam.id })
          .from(jobHiringTeam)
          .where(
            and(
              eq(jobHiringTeam.workspaceId, input.workspaceId),
              eq(jobHiringTeam.jobId, applications.jobId),
              eq(jobHiringTeam.userId, input.userId),
            ),
          ),
      ),
    ),
  )!;
}
