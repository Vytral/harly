import "server-only";

import { getBlindFeedbackMode, owedFeedbackApplicationIds } from "@/features/scorecards/blind-mode";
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
  const mode = await getBlindFeedbackMode(viewer.workspaceId);
  if (mode === "off") return new Set();
  if (mode !== "strict" && viewer.permissions.includes(SEES_ALL_FEEDBACK_PERMISSION)) {
    return new Set();
  }
  return owedFeedbackApplicationIds(viewer, applicationIds);
}
