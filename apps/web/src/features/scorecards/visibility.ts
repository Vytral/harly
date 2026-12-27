import "server-only";

import { and, eq, exists, isNull, notInArray, or, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db, scorecards } from "@harly/db";

import {
  getBlindFeedbackMode,
  owedFeedbackApplicationIds,
} from "@/features/scorecards/blind-mode";
import type { Permission } from "@/features/workspaces/permissions";

/**
 * Blind feedback. While a workspace has it on (the default), an interviewer
 * sees other people's scorecards on an application only after submitting their
 * own for that application, so one opinion cannot anchor the next. The check
 * lives here so the profile, MCP and AI readers agree.
 *
 * Always visible: your own scorecards and scorecards not tied to an
 * application. Decision makers (the owner and admins, who hold every
 * permission, plus roles that edit jobs) see everything, except in strict mode
 * on the applications they still owe feedback on themselves. Strict mode holds
 * the same applications back from everyone else too, even after an earlier
 * scorecard. The REST API is not filtered: a key is issued by an admin for a
 * workspace-wide integration.
 */

/** Permission that marks a decision maker, who always sees all feedback. */
export const SEES_ALL_FEEDBACK_PERMISSION: Permission = "jobs:edit";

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
  const mode = await getBlindFeedbackMode(viewer.workspaceId);
  const decides = viewer.permissions.includes(SEES_ALL_FEEDBACK_PERMISSION);
  if (mode === "off" || (mode === "standard" && decides)) return undefined;
  const owed = mode === "strict" ? [...(await owedFeedbackApplicationIds(viewer))] : [];
  if (decides && owed.length === 0) return undefined;
  const notOwed = owed.length > 0 ? notInArray(scorecards.applicationId, owed) : undefined;
  const mine = alias(scorecards, "my_scorecards");
  return or(
    eq(scorecards.authorId, viewer.userId),
    isNull(scorecards.applicationId),
    decides
      ? notOwed
      : and(
          notOwed,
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
        ),
  );
}

/**
 * Pure form of the same rule for readers that already hold the rows (the
 * candidate profile). Returns the visible rows and how many were held back.
 * `owed` is what `owedFeedbackApplicationIds` returns; only strict mode uses it.
 */
export function splitVisibleScorecards<
  T extends { applicationId: string | null; authorId: string },
>(
  rows: readonly T[],
  viewer: {
    userId: string;
    permissions: readonly Permission[];
    blindEnabled: boolean;
    strict?: boolean;
    owed?: ReadonlySet<string>;
  },
): { visible: T[]; hidden: number } {
  const decides = viewer.permissions.includes(SEES_ALL_FEEDBACK_PERMISSION);
  if (!viewer.blindEnabled || (!viewer.strict && decides)) {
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
      (!(viewer.strict && viewer.owed?.has(row.applicationId)) &&
        (decides || submitted.has(row.applicationId))),
  );
  return { visible, hidden: rows.length - visible.length };
}
