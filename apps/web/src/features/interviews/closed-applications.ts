import "server-only";

import { and, asc, eq, gt, inArray, ne } from "drizzle-orm";

import { applications, db, interviews } from "@harly/db";

import { createLogger } from "@/lib/logger";

import { closeInterview } from "./lifecycle";

const log = createLogger("interviews");

/**
 * Cancel the upcoming interviews of applications that were just rejected,
 * withdrawn or hired, the way a recruiter would: the candidate and interviewers
 * are told, and calendar events and video meetings are removed. Interviews whose
 * time has passed are left for the team to mark as completed or no-show.
 *
 * Runs after the decision has committed and never throws. An application that
 * was reopened in the meantime keeps its interviews.
 */
export async function cancelInterviewsOfClosedApplications(input: {
  workspaceId: string;
  actorUserId: string | null;
  applicationIds: readonly string[];
  database?: typeof db;
  now?: Date;
}): Promise<void> {
  if (input.applicationIds.length === 0) return;
  const database = input.database ?? db;
  try {
    const upcoming = await database
      .select({ id: interviews.id })
      .from(interviews)
      .innerJoin(applications, eq(applications.id, interviews.applicationId))
      .where(
        and(
          eq(interviews.workspaceId, input.workspaceId),
          inArray(interviews.applicationId, [...input.applicationIds]),
          eq(interviews.status, "scheduled"),
          gt(interviews.scheduledAt, input.now ?? new Date()),
          ne(applications.status, "active"),
        ),
      )
      .orderBy(asc(interviews.scheduledAt));
    for (const { id } of upcoming) {
      try {
        await closeInterview(
          {
            workspaceId: input.workspaceId,
            actorUserId: input.actorUserId,
            via: "system",
            database,
          },
          id,
          "canceled",
        );
      } catch (error) {
        log.error({ error, interviewId: id }, "could not cancel the interview of a closed application");
      }
    }
  } catch (error) {
    log.error({ error }, "could not look up the interviews of closed applications");
  }
}
