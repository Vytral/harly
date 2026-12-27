import "server-only";

import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";

import {
  db,
  interviewFeedbackRequests,
  interviewParticipants,
  interviews,
  scorecards,
  workspaceSettings,
} from "@harly/db";

import { SEES_ALL_FEEDBACK_PERMISSION } from "@/features/scorecards/visibility";
import type { Permission } from "@/features/workspaces/permissions";

export type ScoreViewer = {
  workspaceId: string;
  userId: string;
  permissions: readonly Permission[];
};

/** What a tool says instead of a withheld evaluation. */
export const HIDDEN_EVALUATION_NOTE =
  "Hidden by blind feedback until you submit your own feedback on this application.";

/**
 * The applications whose automatic score and verdicts this person may not see
 * yet: they are a panelist who has not submitted (or declined) their feedback.
 * Decision makers are exempt as for scorecards, unless the workspace chose
 * strict blind review. Without `applicationIds`, every such application.
 */
export async function hiddenScoreApplicationIds(
  viewer: ScoreViewer,
  applicationIds?: readonly string[],
): Promise<Set<string>> {
  if (applicationIds && applicationIds.length === 0) return new Set();
  const [settings] = await db
    .select({
      enabled: workspaceSettings.blindFeedbackEnabled,
      strict: workspaceSettings.blindFeedbackStrict,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, viewer.workspaceId))
    .limit(1);
  // No settings row yet means the default: blind.
  if (settings && !settings.enabled) return new Set();
  if (settings?.strict !== true && viewer.permissions.includes(SEES_ALL_FEEDBACK_PERMISSION)) {
    return new Set();
  }

  const wanted = applicationIds ? [...applicationIds] : null;
  const requestApplication = sql<string>`coalesce(${interviewFeedbackRequests.applicationId}, ${interviews.applicationId})`;
  const [requested, panels] = await Promise.all([
    db
      .select({ applicationId: requestApplication })
      .from(interviewFeedbackRequests)
      .leftJoin(interviews, eq(interviews.id, interviewFeedbackRequests.interviewId))
      .where(
        and(
          eq(interviewFeedbackRequests.workspaceId, viewer.workspaceId),
          eq(interviewFeedbackRequests.userId, viewer.userId),
          eq(interviewFeedbackRequests.status, "pending"),
          wanted ? inArray(requestApplication, wanted) : undefined,
        ),
      ),
    // Panelists of an interview that has no request yet (it has not ended).
    db
      .select({ applicationId: interviews.applicationId })
      .from(interviews)
      .leftJoin(
        interviewParticipants,
        and(
          eq(interviewParticipants.interviewId, interviews.id),
          eq(interviewParticipants.userId, viewer.userId),
        ),
      )
      .leftJoin(
        interviewFeedbackRequests,
        and(
          eq(interviewFeedbackRequests.interviewId, interviews.id),
          eq(interviewFeedbackRequests.userId, viewer.userId),
        ),
      )
      .leftJoin(
        scorecards,
        and(eq(scorecards.interviewId, interviews.id), eq(scorecards.authorId, viewer.userId)),
      )
      .where(
        and(
          eq(interviews.workspaceId, viewer.workspaceId),
          inArray(interviews.status, ["scheduled", "completed"]),
          or(
            eq(interviews.interviewerId, viewer.userId),
            ne(interviewParticipants.role, "observer"),
          ),
          isNull(interviewFeedbackRequests.id),
          isNull(scorecards.id),
          wanted ? inArray(interviews.applicationId, wanted) : undefined,
        ),
      ),
  ]);
  return new Set([...requested, ...panels].map((row) => row.applicationId));
}
