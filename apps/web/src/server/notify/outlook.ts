import "server-only";

import { eq } from "drizzle-orm";

import { isDemoMode } from "@harly/config";
import { db, workspaceSettings } from "@harly/db";

import { recordIntegrationSuccess } from "@/features/integrations/health/repository";
import { safeErrorFields } from "@/features/integrations/health/model";
import { getWorkspaceOutlookConfig, recordOutlookCallFailure } from "@/lib/outlook/config";
import { getMe, sendMail } from "@/lib/outlook/client";
import { WEBHOOK_EVENT_LABELS, type WebhookEvent } from "@/server/webhooks/events";
import { createLogger } from "@/lib/logger";
import { withoutCandidateNames } from "@/server/notify/names";

const log = createLogger("notify-outlook");

const EVENT_EMOJI: Partial<Record<WebhookEvent, string>> = {
  "application.created": "📥",
  "application.stage_changed": "↗️",
  "application.hired": "🎉",
  "application.rejected": "🚫",
  "candidate.created": "👤",
  "candidate.updated": "✏️",
  "candidate.referred": "🙌",
  "candidate.referral_deleted": "🗑️",
  "interview.scheduled": "📅",
  "interview.canceled": "❌",
  "interview.completed": "✅",
  "interview.rescheduled": "🔄",
  "task.completed": "✅",
  "job.published": "📣",
};

function describe(
  event: WebhookEvent,
  data: Record<string, unknown>,
): string | null {
  const candidate = data.candidate as
    | Record<string, unknown>
    | undefined;
  const application = data.application as
    | Record<string, unknown>
    | undefined;
  const job = data.job as Record<string, unknown> | undefined;

  const who =
    (candidate?.name as string) ||
    (candidate?.email as string) ||
    (application?.candidateName as string) ||
    null;
  const role =
    (job?.title as string) ||
    (application?.jobTitle as string) ||
    null;

  if (event === "job.published") return role ? `"${role}" is now live` : null;
  if (who && role) return `${who} → ${role}`;
  return who ?? role ?? null;
}

/**
 * Send an email notification via Microsoft Graph when a domain event occurs.
 * Fire-and-forget: never throws.
 */
export async function notifyOutlookEvent(
  workspaceId: string,
  event: WebhookEvent,
  data: Record<string, unknown>,
): Promise<void> {
  // Public demo: never send Microsoft Graph mail from domain-event notify.
  if (isDemoMode()) return;
  try {
    const config = await getWorkspaceOutlookConfig(workspaceId);
    if (!config || !config.events.includes(event)) return;
    // Nothing is sent until someone saved the settings (a calendar is chosen then).
    if (!config.calendarId) return;

    const emoji = EVENT_EMOJI[event] ?? "🔔";
    const title = WEBHOOK_EVENT_LABELS[event] ?? event;
    const detail = describe(event, await withoutCandidateNames(workspaceId, data));

    const subject = detail ? `${title} , ${detail}` : title;
    // Names come from candidates: never markup.
    const safe = detail?.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const body = `
      <div style="font-family: -apple-system, sans-serif; padding: 16px;">
        <p style="font-size: 16px;">${emoji} <strong>${title}</strong></p>
        ${safe ? `<p style="color: #666;">${safe}</p>` : ""}
        <p style="margin-top: 16px; font-size: 12px; color: #999;">
          Sent by Harly ATS
        </p>
      </div>
    `;

    // The notice goes to the connected account itself.
    const [row] = await db
      .select({ email: workspaceSettings.outlookAccountEmail })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId));
    const to = row?.email ?? (await getMe(config.accessToken)).mail;
    if (!to) return;
    try {
      await sendMail(config.accessToken, {
        to: [to],
        subject: `[Harly] ${subject}`,
        body,
      });
    } catch (sendError) {
      await recordOutlookCallFailure(workspaceId, sendError, config.refreshTokenCiphertext);
      throw sendError;
    }
    await recordIntegrationSuccess(workspaceId, "outlook");
  } catch (error) {
    log.error({ workspaceId, event, ...safeErrorFields(error) }, "outlook send failed");
  }
}
