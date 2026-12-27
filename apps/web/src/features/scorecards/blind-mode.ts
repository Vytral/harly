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

/**
 * `standard` blinds interviewers until they submit; `strict` also blinds
 * decision makers while they owe feedback themselves.
 */
export type BlindFeedbackMode = "off" | "standard" | "strict";

export function blindFeedbackMode(
  settings: { enabled: boolean; strict: boolean | null } | undefined,
): BlindFeedbackMode {
  // No settings row yet means the default: blind.
  if (!settings) return "standard";
  if (!settings.enabled) return "off";
  return settings.strict === true ? "strict" : "standard";
}

export async function getBlindFeedbackMode(workspaceId: string): Promise<BlindFeedbackMode> {
  const [settings] = await db
    .select({
      enabled: workspaceSettings.blindFeedbackEnabled,
      strict: workspaceSettings.blindFeedbackStrict,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return blindFeedbackMode(settings);
}

/**
 * The applications this person still owes feedback on: an open feedback request,
 * or a seat on an interview that has no request yet and no scorecard of theirs.
 * Without `applicationIds`, every such application.
 */
export async function owedFeedbackApplicationIds(
  viewer: { workspaceId: string; userId: string },
  applicationIds?: readonly string[],
): Promise<Set<string>> {
  if (applicationIds && applicationIds.length === 0) return new Set();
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
