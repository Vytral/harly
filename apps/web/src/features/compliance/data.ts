import "server-only";

import { eq } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";

import { readHiringComplianceSettings, type HiringComplianceSettings } from "./config";

/**
 * A workspace's self-identification and notice settings. Callers check
 * permission first (settings pages) or only use it for public job rendering.
 */
export async function getWorkspaceHiringCompliance(workspaceId: string): Promise<HiringComplianceSettings> {
  const [row] = await db
    .select({ config: workspaceSettings.careerPageConfig })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return readHiringComplianceSettings(row?.config);
}
