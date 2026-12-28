import "server-only";

import { eq } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";

import { readAccommodationContact, type AccommodationContact } from "./accommodation-contact";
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

/** The contact for adjustments, or null when nothing is configured. Public: candidates read it. */
export async function getAccommodationContact(workspaceId: string): Promise<AccommodationContact | null> {
  const [row] = await db
    .select({
      text: workspaceSettings.accommodationContactText,
      channel: workspaceSettings.accommodationContactChannel,
      value: workspaceSettings.accommodationContactValue,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row ? readAccommodationContact(row) : null;
}
