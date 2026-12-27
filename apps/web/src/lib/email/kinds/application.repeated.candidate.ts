import { createElement } from "react";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { CandidatePortalNotice, candidatePortalNoticeSubject } from "@harly/emails";

import { candidateAt, firstEntryUrl } from "@/features/candidate-links/first-entry";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { isPortalEnabled } from "@/lib/portal-auth";

import { byCandidateEmail } from "./locale";
import { optional, required } from "./payload";
import { appBaseUrl, recordOutboundConversation } from "./shared";
import { defineOutboxKind } from "./define";

/** To the owner of an address that applied again to the same job. */
export default defineOutboxKind({
  kind: "application.repeated.candidate",
  suppression: "transactional",
  localeRecipient: byCandidateEmail,
  payload: z.looseObject({
    candidateId: required("Missing candidateId in payload."),
    candidateEmail: required("Missing candidateEmail in payload."),
    applicationId: required("Missing applicationId in payload."),
    jobTitle: optional(),
    workspaceName: optional(),
    recipientLocale: optional<string | null>(),
  }),
  async check({ row, fail }, payload) {
    if (!(await candidateAt(row.workspaceId, payload.candidateId, { email: payload.candidateEmail }))) {
      return { done: await fail("The candidate is no longer active.") };
    }
    return { data: undefined };
  },
  async deliver({ row, send, markSent, fail, candidateOptions }, payload) {
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const locale = resolveEmailLocale(payload.recipientLocale);
    const entryUrl = await firstEntryUrl({
      workspaceId: row.workspaceId,
      applicationId: payload.applicationId,
      candidateId: payload.candidateId,
      email: payload.candidateEmail,
    });
    const url =
      entryUrl ??
      ((await isPortalEnabled(row.workspaceId))
        ? `${appBaseUrl()}/portal/applications/${payload.applicationId}`
        : undefined);
    const content = {
      variant: "alreadyReceived" as const,
      locale,
      jobTitle: payload.jobTitle ?? "",
      companyName: payload.workspaceName ?? "",
    };
    const subject = candidatePortalNoticeSubject(content);
    const delivered = await send({
      to: payload.candidateEmail,
      subject,
      react: createElement(CandidatePortalNotice, {
        ...content,
        url,
        signsIn: Boolean(entryUrl),
        companyLogoUrl: branding.logoUrl ?? undefined,
        hideBranding: branding.hideBranding,
        accentColor: branding.primaryColor ?? undefined,
        socialLinks: branding.socialLinks,
      }),
      ...(await candidateOptions({ email: payload.candidateEmail, applicationId: payload.applicationId })),
    });
    if (!delivered) return fail("Email provider did not accept the repeated application notice.");
    await markSent(delivered);
    await recordOutboundConversation({
      workspaceId: row.workspaceId,
      toEmail: payload.candidateEmail,
      subject,
      outboxRowId: row.id,
      delivered,
      applicationId: payload.applicationId,
    });
    return true;
  },
});
