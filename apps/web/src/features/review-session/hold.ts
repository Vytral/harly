import "server-only";

import { eq } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";

import { DEFAULT_HOLD_MINUTES } from "./shared";

/** The stored setting: NULL was never chosen. */
export async function getReviewHoldSetting(workspaceId: string): Promise<number | null> {
  const [row] = await db
    .select({ minutes: workspaceSettings.reviewRejectionHoldMinutes })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row?.minutes ?? null;
}

/** How long a rejection made in a review session keeps its email back; 0 does not. */
export async function getReviewHoldMinutes(workspaceId: string): Promise<number> {
  return (await getReviewHoldSetting(workspaceId)) ?? DEFAULT_HOLD_MINUTES;
}
