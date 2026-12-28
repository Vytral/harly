import { isDemoMode } from "@harly/config";
import { eq } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";

import type { WebhookEvent } from "@/server/webhooks/events";
import { createLogger } from "@/lib/logger";
import { keepAlive } from "@harly/db/background";
import { withoutCandidateNames } from "@/server/notify/names";

const log = createLogger("notify-zoom");

/**
 * Fire-and-forget: never throws.
 */
export async function notifyZoomEvent(
  workspaceId: string,
  event: WebhookEvent,
  data: Record<string, unknown>,
): Promise<void> {
  if (isDemoMode()) return;
  const webhookUrl = process.env.ZOOM_WEBHOOK_URL;
  if (!webhookUrl) return;

  const [settings] = await db
    .select({ zoomAccountEmail: workspaceSettings.zoomAccountEmail })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);

  if (!settings?.zoomAccountEmail) return;

  const payload = {
    event,
    workspace_id: workspaceId,
    zoom_account_email: settings.zoomAccountEmail,
    data: await withoutCandidateNames(workspaceId, data),
    timestamp: new Date().toISOString(),
  };

  keepAlive(fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).catch((error) => {
    log.error({ error }, "failed to send webhook");
  }), "Zoom post");
}
