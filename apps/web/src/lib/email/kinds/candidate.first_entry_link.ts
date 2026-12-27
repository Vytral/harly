import { createElement } from "react";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { CandidatePortalNotice, candidatePortalNoticeSubject } from "@harly/emails";

import { firstEntryUrl } from "@/features/candidate-links/first-entry";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";

import { byCandidateEmail } from "./locale";
import { optional, required } from "./payload";
import { defineOutboxKind } from "./define";

/**
 * The replacement a candidate asked for. A sign-in message, so it is not copied
 * into the team's inbox.
 */
export default defineOutboxKind({
  kind: "candidate.first_entry_link",
  suppression: "transactional",
  localeRecipient: byCandidateEmail,
  payload: z.looseObject({
    candidateId: required("Missing candidateId in payload."),
    candidateEmail: required("Missing candidateEmail in payload."),
    applicationId: optional<string | null>(),
    workspaceName: optional(),
    recipientLocale: optional<string | null>(),
  }),
  async deliver({ row, send, markSent, fail, cancel, candidateOptions }, payload) {
    const url = await firstEntryUrl({
      workspaceId: row.workspaceId,
      applicationId: payload.applicationId ?? null,
      candidateId: payload.candidateId,
      email: payload.candidateEmail,
      renewal: true,
    });
    if (!url) return cancel("Not sent: the candidate can no longer be signed in by an emailed link.");
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const content = {
      variant: "newLink" as const,
      locale: resolveEmailLocale(payload.recipientLocale),
      jobTitle: "",
      companyName: payload.workspaceName ?? "",
    };
    const delivered = await send({
      to: payload.candidateEmail,
      subject: candidatePortalNoticeSubject(content),
      react: createElement(CandidatePortalNotice, {
        ...content,
        url,
        signsIn: true,
        companyLogoUrl: branding.logoUrl ?? undefined,
        hideBranding: branding.hideBranding,
        accentColor: branding.primaryColor ?? undefined,
        socialLinks: branding.socialLinks,
      }),
      ...(await candidateOptions({ email: payload.candidateEmail, applicationId: payload.applicationId })),
    });
    if (!delivered) return fail("Email provider did not accept the sign-in link.");
    await markSent(delivered);
    return true;
  },
});
