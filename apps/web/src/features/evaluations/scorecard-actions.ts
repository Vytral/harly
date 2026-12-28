"use server";

import { and, eq } from "drizzle-orm";

import { applications, db } from "@harly/db";

import { assertMayGiveFeedback, findOwnScorecard } from "@/features/scorecards/service";
import { pinnedRubricId } from "@/features/interview-kits/pin";
import { findActiveJobStage } from "@/features/scorecards/stage";
import { getMemberPermissions } from "@/features/workspaces/member-permissions";
import { operationPermission } from "@/features/workspaces/operation-permissions";
import { requireApplicationPermission } from "@/features/workspaces/permissions-server";
import { seesPrivateCriteria } from "@/features/workspaces/connection-view";

import { loadScorecardCriteria, type ScorecardCriteria } from "./scorecard-criteria";
import { structuredEntries, type ScorecardEntry } from "./scorecard-entries";

export type ScorecardSetup = {
  userId: string;
  criteria: ScorecardCriteria | null;
  /** The author's own scorecard this form would edit. Never anyone else's. */
  saved: {
    rating: "strong" | "mixed" | "weak";
    comment: string | null;
    entries: ScorecardEntry[];
    updatedAt: string;
  } | null;
};

/**
 * What the scorecard form starts from. Returns null to someone who may not give
 * feedback here; saving explains why.
 */
export async function getScorecardSetupAction(input: {
  applicationId: string;
  stageId?: string | null;
  interviewId?: string | null;
}): Promise<ScorecardSetup | null> {
  try {
    const context = await requireApplicationPermission(
      operationPermission("scorecard.submit"),
      input.applicationId,
    );
    const workspaceId = context.organization.id;
    const userId = context.user.id;
    const [application] = await db
      .select({ jobId: applications.jobId, currentStageId: applications.currentStageId })
      .from(applications)
      .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, input.applicationId)))
      .limit(1);
    if (!application) return null;
    await assertMayGiveFeedback({
      workspaceId,
      userId,
      applicationId: input.applicationId,
      jobId: application.jobId,
    });
    const stageId = input.stageId ?? application.currentStageId;
    const stage = stageId
      ? await findActiveJobStage(db, { workspaceId, jobId: application.jobId, stageId })
      : null;
    const own = await findOwnScorecard(db, {
      workspaceId,
      applicationId: input.applicationId,
      userId,
      interviewId: input.interviewId ?? null,
      stageId: stage?.id ?? null,
    });
    const seesPrivate = seesPrivateCriteria(await getMemberPermissions(workspaceId, userId));
    const load = (rubricId?: string | null) =>
      loadScorecardCriteria({ workspaceId, jobId: application.jobId, rubricId, seesPrivate });
    // A saved scorecard stays on the version it was filled against; a new one
    // for an interview follows the version its kit was written against.
    const pinned =
      own?.rubricId ??
      (input.interviewId
        ? await pinnedRubricId({ workspaceId, jobId: application.jobId, stageId })
        : null);
    return {
      userId,
      criteria: (pinned ? await load(pinned) : null) ?? (await load()),
      saved: own
        ? {
            rating: own.rating,
            comment: own.comment,
            entries: structuredEntries(own.criteria, seesPrivate),
            updatedAt: own.updatedAt.toISOString(),
          }
        : null,
    };
  } catch {
    return null;
  }
}
