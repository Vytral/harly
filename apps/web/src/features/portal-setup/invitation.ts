import "server-only";

import { eq } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";

import { portalTakenByAnotherWorkspace } from "./enablement";

/**
 * Only while nobody has answered and yes is still possible. The caller decides
 * who sees it: an owner or administrator, never in the demo.
 */
export async function portalInvitationDue(workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({
      enabled: workspaceSettings.candidatePortalEnabled,
      answeredAt: workspaceSettings.candidatePortalPromptAnsweredAt,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  if (row?.enabled || row?.answeredAt) return false;
  return !(await portalTakenByAnotherWorkspace(workspaceId));
}
