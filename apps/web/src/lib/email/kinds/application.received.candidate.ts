import { createElement } from "react";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { applications, db } from "@harly/db";
import { resolveEmailLocale } from "@harly/config/email-locale";
import {
  ApplicationReceivedCandidate,
  applicationReceivedCandidateSubject,
} from "@harly/emails";

import { firstEntryUrl } from "@/features/candidate-links/first-entry";
import { withdrawLinkUrl } from "@/features/candidate-links/withdraw-link";
import { promisedResponseDays } from "@/features/applications/response-promise";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { getPublicBoardLinks } from "@/lib/public-urls";

import { byCandidateEmail } from "./locale";
import { optional, required } from "./payload";
import {
  appBaseUrl,
  hasActiveCandidateRecipient,
  recordOutboundConversation,
} from "./shared";
import { defineOutboxKind } from "./define";

async function responseDaysOf(workspaceId: string, applicationId: string | undefined) {
  if (!applicationId) return null;
  const [application] = await db
    .select({ jobId: applications.jobId })
    .from(applications)
    .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, applicationId)))
    .limit(1);
  return application ? promisedResponseDays(workspaceId, application.jobId) : null;
}

export default defineOutboxKind({
  kind: "application.received.candidate",
  suppression: "transactional",
  localeRecipient: byCandidateEmail,
  payload: z.looseObject({
    candidateEmail: required("Missing candidateEmail in payload."),
    candidateFirstName: optional(),
    jobTitle: optional(),
    workspaceName: optional(),
    workspaceSlug: optional(),
    applicationId: optional(),
    portalEnabled: optional<boolean>(),
    recipientLocale: optional<string | null>(),
  }),
  async check({ row, fail }, payload) {
    if (
      !(await hasActiveCandidateRecipient(
        row.workspaceId,
        payload.candidateEmail,
      ))
    ) {
      return { done: await fail("The candidate is no longer active.") };
    }
    return { data: undefined };
  },
  async deliver({ row, send, markSent, fail, candidateOptions }, payload) {
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const recipientLocale = resolveEmailLocale(payload.recipientLocale);
    // The workspace's canonical board: the site root for the workspace served
    // there, `/board/<slug>` for the others.
    const jobBoardUrl = payload.workspaceSlug
      ? (await getPublicBoardLinks(payload.workspaceSlug, appBaseUrl()))
          .boardUrl
      : `${appBaseUrl()}/`;
    // Someone with no way into the portal yet gets a link that lets them in.
    const entryUrl =
      payload.portalEnabled && payload.applicationId
        ? await firstEntryUrl({
            workspaceId: row.workspaceId,
            applicationId: payload.applicationId,
            email: payload.candidateEmail,
          })
        : null;
    const portalUrl =
      entryUrl ??
      (payload.portalEnabled && payload.applicationId
        ? `${appBaseUrl()}/portal/applications/${payload.applicationId}`
        : undefined);
    // The profile would only meet them with a sign-in form.
    const profileUrl =
      payload.portalEnabled && !entryUrl ? `${appBaseUrl()}/portal/profile` : undefined;
    const withdrawUrl = await withdrawLinkUrl({
      workspaceId: row.workspaceId,
      applicationId: payload.applicationId ?? null,
      email: payload.candidateEmail,
    });
    const responseDays = await responseDaysOf(row.workspaceId, payload.applicationId);
    const candidateSubject = applicationReceivedCandidateSubject({
      jobTitle: payload.jobTitle ?? "",
      companyName: payload.workspaceName ?? "",
      locale: recipientLocale,
    });
    const delivered = await send({
      to: payload.candidateEmail,
      subject: candidateSubject,
      react: createElement(ApplicationReceivedCandidate, {
        candidateName: payload.candidateFirstName ?? "",
        locale: recipientLocale,
        jobTitle: payload.jobTitle ?? "",
        companyName: payload.workspaceName ?? "",
        companyLogoUrl: branding.logoUrl ?? undefined,
        hideBranding: branding.hideBranding,
        accentColor: branding.primaryColor ?? undefined,
        socialLinks: branding.socialLinks,
        jobBoardUrl,
        portalUrl,
        profileUrl,
        signsIn: Boolean(entryUrl),
        withdrawUrl: withdrawUrl ?? undefined,
        responseDays: responseDays ?? undefined,
      }),
      ...(await candidateOptions({
        email: payload.candidateEmail,
        applicationId: payload.applicationId,
      })),
    });
    if (!delivered) {
      return fail(
        "Email provider did not accept the application confirmation.",
      );
    }
    await markSent(delivered);
    await recordOutboundConversation({
      workspaceId: row.workspaceId,
      toEmail: payload.candidateEmail,
      subject: candidateSubject,
      outboxRowId: row.id,
      delivered,
      applicationId: payload.applicationId,
    });
    return true;
  },
});
