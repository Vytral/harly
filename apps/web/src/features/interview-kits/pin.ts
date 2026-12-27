import "server-only";

import { and, eq, isNull, or } from "drizzle-orm";

import { db, interviewKits } from "@harly/db";

import type { KitItem } from "./model";

/**
 * The kit an interview uses: the one of the stage, else the job's default. No
 * permission check: callers have resolved the workspace and the job.
 */
export async function findKit(input: { workspaceId: string; jobId: string; stageId: string | null }) {
  const rows = await db
    .select()
    .from(interviewKits)
    .where(
      and(
        eq(interviewKits.workspaceId, input.workspaceId),
        eq(interviewKits.jobId, input.jobId),
        input.stageId
          ? or(eq(interviewKits.stageId, input.stageId), isNull(interviewKits.stageId))
          : isNull(interviewKits.stageId),
      ),
    );
  return rows.find((row) => row.stageId === input.stageId) ?? rows[0] ?? null;
}

/**
 * The criteria version that kit was written against. Publishing a new version
 * leaves a kit in use on this one until somebody saves the kit again.
 */
export async function pinnedRubricId(input: { workspaceId: string; jobId: string; stageId: string | null }) {
  const kit = await findKit(input);
  return ((kit?.items ?? []) as KitItem[])[0]?.rubricId ?? null;
}
