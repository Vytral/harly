import { createElement } from "react";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { candidateLinks } from "@harly/db";
import { JobAlertEmail, jobAlertEmailSubject } from "@harly/emails";

import { issueCandidateLink } from "@/features/candidate-links/service";
import {
  findSubscription,
  JOB_ALERT_LINK_PURPOSE,
  jobAlertsEnabled,
  PENDING_TTL_MS,
  workspaceOfAlerts,
} from "@/features/job-alerts/service";
import { alertPreferencesUrl } from "@/features/job-alerts/token";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";

import { defineOutboxKind } from "./define";
import { optional, required } from "./payload";

/**
 * The only email an unconfirmed address gets. For a confirmed one, the way to
 * its preferences. The text is fixed: nothing typed in the form is repeated.
 */
export default defineOutboxKind({
  kind: "job.alert.confirm",
  suppression: "bulk",
  silentFailure: true,
  payload: z.looseObject({
    subscriptionId: required("Missing subscriptionId in payload."),
    recipientEmail: required("Missing recipientEmail in payload."),
    recipientLocale: optional<string | null>(),
  }),
  async check({ row, cancel }, payload) {
    const subscription = await findSubscription(row.workspaceId, payload.subscriptionId);
    const workspace = await workspaceOfAlerts(row.workspaceId);
    if (!subscription || !workspace || subscription.email !== payload.recipientEmail) {
      return { done: await cancel("Cancelled: the subscription no longer exists.") };
    }
    if (!(await jobAlertsEnabled(row.workspaceId))) {
      return { done: await cancel("Cancelled: job alerts are switched off.") };
    }
    const expiresAt = subscription.createdAt.getTime() + PENDING_TTL_MS;
    if (!subscription.confirmedAt && expiresAt <= Date.now()) {
      return { done: await cancel("Cancelled: the time to confirm has passed.") };
    }
    return { data: { subscription, workspace, expiresAt } };
  },
  async deliver({ row, database, send, markSent, fail, candidateOptions }, payload, { subscription, workspace, expiresAt }) {
    let url = alertPreferencesUrl({ workspaceId: row.workspaceId, subscriptionId: subscription.id });
    if (!subscription.confirmedAt) {
      // Only the newest confirmation works.
      await database
        .update(candidateLinks)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(candidateLinks.workspaceId, row.workspaceId),
            eq(candidateLinks.purpose, JOB_ALERT_LINK_PURPOSE),
            sql`${candidateLinks.data}->>'subscriptionId' = ${subscription.id}`,
            isNull(candidateLinks.usedAt),
            isNull(candidateLinks.revokedAt),
          ),
        );
      url = (
        await issueCandidateLink(database, {
          workspaceId: row.workspaceId,
          purpose: JOB_ALERT_LINK_PURPOSE,
          data: { subscriptionId: subscription.id },
          ttlMs: expiresAt - Date.now(),
        })
      ).url;
    }
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const content = {
      variant: subscription.confirmedAt ? ("manage" as const) : ("confirm" as const),
      locale: resolveEmailLocale(payload.recipientLocale),
      companyName: workspace.name,
    };
    const options = await candidateOptions({ email: subscription.email });
    const delivered = await send({
      to: subscription.email,
      subject: jobAlertEmailSubject(content),
      react: createElement(JobAlertEmail, {
        ...content,
        url,
        companyLogoUrl: branding.logoUrl ?? undefined,
        hideBranding: branding.hideBranding,
        accentColor: branding.primaryColor ?? undefined,
        socialLinks: branding.socialLinks,
      }),
      ...options,
      // A confirmation is not a mailing: it offers nothing to unsubscribe from.
      headers: withoutUnsubscribe(options.headers),
    });
    if (!delivered) return fail("Email provider did not accept the job alert email.");
    await markSent(delivered);
    return true;
  },
});

function withoutUnsubscribe(headers: Record<string, string> | undefined) {
  if (!headers) return headers;
  const { "List-Unsubscribe": _list, "List-Unsubscribe-Post": _post, ...rest } = headers;
  return rest;
}
