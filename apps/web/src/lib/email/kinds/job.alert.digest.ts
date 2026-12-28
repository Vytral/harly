import { createElement } from "react";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { JobAlertEmail, jobAlertEmailSubject } from "@harly/emails";

import { findSubscription, jobAlertsEnabled, openJobs, workspaceOfAlerts } from "@/features/job-alerts/service";
import { alertPreferencesUrl, alertUnsubscribeHeaders } from "@/features/job-alerts/token";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { getPublicBoardLinks } from "@/lib/public-urls";

import { defineOutboxKind } from "./define";
import { optional, required } from "./payload";

/** Jobs listed in one email; the others are counted, with a link to the board. */
const LISTED = 20;

/** The weekly list of new jobs. Which of them are still open is decided when it leaves. */
export default defineOutboxKind({
  kind: "job.alert.digest",
  suppression: "bulk",
  silentFailure: true,
  payload: z.looseObject({
    subscriptionId: required("Missing subscriptionId in payload."),
    recipientEmail: required("Missing recipientEmail in payload."),
    jobIds: required<string[]>("Missing jobIds in payload."),
    recipientLocale: optional<string | null>(),
  }),
  async check({ row, cancel }, payload) {
    const subscription = await findSubscription(row.workspaceId, payload.subscriptionId);
    const workspace = await workspaceOfAlerts(row.workspaceId);
    if (!workspace || !subscription?.confirmedAt || subscription.email !== payload.recipientEmail) {
      return { done: await cancel("Cancelled: the address unsubscribed.") };
    }
    if (!(await jobAlertsEnabled(row.workspaceId))) {
      return { done: await cancel("Cancelled: job alerts are switched off.") };
    }
    const listed = (await openJobs(row.workspaceId)).filter((job) => payload.jobIds.includes(job.id));
    if (listed.length === 0) return { done: await cancel("Cancelled: none of the jobs is open any more.") };
    return { data: { subscription, workspace, listed } };
  },
  async deliver({ row, send, markSent, fail, candidateOptions }, payload, { subscription, workspace, listed }) {
    const claim = { workspaceId: row.workspaceId, subscriptionId: subscription.id };
    const [branding, links, options] = await Promise.all([
      getWorkspaceEmailBranding(row.workspaceId),
      getPublicBoardLinks(workspace.slug),
      candidateOptions({ email: subscription.email }),
    ]);
    const content = {
      variant: "digest" as const,
      locale: resolveEmailLocale(payload.recipientLocale),
      companyName: workspace.name,
      more: Math.max(0, listed.length - LISTED),
      boardUrl: links.boardUrl,
      jobs: listed.slice(0, LISTED).map((job) => ({
        title: job.title,
        detail: [job.department, job.location].filter(Boolean).join(" · "),
        url: links.jobUrl(job.slug),
      })),
    };
    const delivered = await send({
      to: subscription.email,
      subject: jobAlertEmailSubject(content),
      react: createElement(JobAlertEmail, {
        ...content,
        url: alertPreferencesUrl(claim),
        companyLogoUrl: branding.logoUrl ?? undefined,
        hideBranding: branding.hideBranding,
        accentColor: branding.primaryColor ?? undefined,
        socialLinks: branding.socialLinks,
      }),
      ...options,
      // This list's own unsubscribe, not the workspace's: it deletes the address.
      headers: { ...options.headers, ...alertUnsubscribeHeaders(claim) },
    });
    if (!delivered) return fail("Email provider did not accept the job alert.");
    await markSent(delivered);
    return true;
  },
});
