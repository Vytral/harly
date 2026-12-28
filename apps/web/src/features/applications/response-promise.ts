import "server-only";

import { eq } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";

import { resolveEntryStage } from "@/features/pipeline/stage-resolver";

/**
 * The response time promised to someone who has just applied to a job, or null
 * where the company set none or does not show application status. Read from the
 * job's first stage and not from an application, so a repeated application
 * reads exactly like a first one.
 */
export async function promisedResponseDays(workspaceId: string, jobId: string): Promise<number | null> {
  const [settings] = await db
    .select({
      showStatus: workspaceSettings.portalShowApplicationStatus,
      days: workspaceSettings.candidateResponseDays,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  if (settings?.showStatus === false) return null;
  const stage = await resolveEntryStage(db, { workspaceId, jobId });
  return stage?.candidateResponseDays ?? settings?.days ?? null;
}
