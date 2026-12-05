"use server";

import { and, eq } from "drizzle-orm";

import { db, interviewSyncs } from "@harly/db";

import { getTranslations } from "@/i18n/server";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requireInterviewPermission } from "@/features/workspaces/permissions-server";
import { createLogger } from "@/lib/logger";

import { retryInterviewSyncForWorkspace } from "./sync-retry";

const log = createLogger("interview-sync-actions");

/**
 * Retry one failed/pending provider operation from the interview detail. The
 * caller needs `interviews:manage` on the interview's job, like any other
 * change to the interview.
 */
export async function retryInterviewSyncAction(input: {
  syncId: string;
}): Promise<{ success: boolean; error?: string; warning?: string }> {
  const t = await getTranslations("server.interviews.syncActions");
  try {
    const { organization } = await getWorkspaceContext();
    const [sync] = await db
      .select({ interviewId: interviewSyncs.interviewId })
      .from(interviewSyncs)
      .where(
        and(
          eq(interviewSyncs.id, input.syncId),
          eq(interviewSyncs.workspaceId, organization.id),
        ),
      )
      .limit(1);
    // Unknown and out-of-scope rows answer alike.
    if (!sync) return { success: false, error: t("retryFailed") };
    await requireInterviewPermission("interviews:manage", sync.interviewId);
    return retryInterviewSyncForWorkspace({
      workspaceId: organization.id,
      syncId: input.syncId,
    });
  } catch (error) {
    log.error(error, "retryInterviewSyncAction failed");
    return { success: false, error: t("retryFailed") };
  }
}
