import "server-only";

import { and, eq, exists, isNull, or, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db, scorecards, workspaceSettings } from "@harly/db";

import type { Permission } from "@/features/workspaces/permissions";

/**
 * Blind feedback. While a workspace has it on (the default), an interviewer
 * sees other people's scorecards on an application only after submitting their
 * own for that application, so one opinion cannot anchor the next. The check
 * lives here so the profile, MCP and AI readers agree.
 *
 * Always visible: your own scorecards, scorecards not tied to an application,
 * and everything for decision makers: the owner and admins (they hold every
 * permission) plus roles that edit jobs (recruiters and hiring managers). The
 * REST API is not filtered: a key is issued by an admin for a workspace-wide
 * integration.
 */

/** Permission that marks a decision maker, who always sees all feedback. */
export const SEES_ALL_FEEDBACK_PERMISSION: Permission = "jobs:edit";

export async function getWorkspaceBlindFeedbackEnabled(
  workspaceId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ enabled: workspaceSettings.blindFeedbackEnabled })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  // No settings row yet means the default: blind.
  return row?.enabled ?? true;
}

/**
 * SQL predicate over `scorecards` limiting a read to what the viewer may see,
 * or undefined when everything is visible. The extra alias finds the viewer's
 * own scorecard on the same application.
 */
export async function scorecardVisibilitySql(viewer: {
  workspaceId: string;
  userId: string;
  permissions: readonly Permission[];
}): Promise<SQL | undefined> {
  if (viewer.permissions.includes(SEES_ALL_FEEDBACK_PERMISSION)) return undefined;
  if (!(await getWorkspaceBlindFeedbackEnabled(viewer.workspaceId))) return undefined;
  const mine = alias(scorecards, "my_scorecards");
  return or(
    eq(scorecards.authorId, viewer.userId),
    isNull(scorecards.applicationId),
    exists(
      db
        .select({ id: mine.id })
        .from(mine)
        .where(
          and(
            eq(mine.workspaceId, viewer.workspaceId),
            eq(mine.applicationId, scorecards.applicationId),
            eq(mine.authorId, viewer.userId),
          ),
        ),
    ),
  );
}

/**
 * Pure form of the same rule for readers that already hold the rows (the
 * candidate profile). Returns the visible rows and how many were held back.
 */
export function splitVisibleScorecards<
  T extends { applicationId: string | null; authorId: string },
>(
  rows: readonly T[],
  viewer: {
    userId: string;
    permissions: readonly Permission[];
    blindEnabled: boolean;
  },
): { visible: T[]; hidden: number } {
  if (!viewer.blindEnabled || viewer.permissions.includes(SEES_ALL_FEEDBACK_PERMISSION)) {
    return { visible: [...rows], hidden: 0 };
  }
  const submitted = new Set(
    rows
      .filter((row) => row.authorId === viewer.userId && row.applicationId)
      .map((row) => row.applicationId),
  );
  const visible = rows.filter(
    (row) =>
      row.authorId === viewer.userId ||
      !row.applicationId ||
      submitted.has(row.applicationId),
  );
  return { visible, hidden: rows.length - visible.length };
}
