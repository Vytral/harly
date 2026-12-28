import { createElement } from "react";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { CandidateCareEmail, candidateCareEmailSubject } from "@harly/emails";

import { issueCandidateLink } from "@/features/candidate-links/service";
import { surveyTarget } from "@/features/survey/service";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { db } from "@harly/db";

import { companyNameOf } from "./company";
import { defineOutboxKind } from "./define";
import { optional, required } from "./payload";

const LINK_TTL_MS = 30 * 86_400_000;

/** One request for an anonymous answer. Whether it may be asked is read again as it leaves. */
export default defineOutboxKind({
  kind: "survey.invitation",
  suppression: "bulk",
  silentFailure: true,
  payload: z.looseObject({
    applicationId: required("Missing applicationId in payload."),
    candidateId: required("Missing candidateId in payload."),
    recipientEmail: required("Missing recipientEmail in payload."),
    recipientLocale: optional<string | null>(),
  }),
  async check({ row, cancel }, payload) {
    if (!(await surveyTarget(row.workspaceId, payload.applicationId))) {
      return { done: await cancel("Cancelled: the outcome can no longer be asked about.") };
    }
    return { data: true };
  },
  async deliver({ row, send, markSent, fail, candidateOptions }, payload) {
    const [branding, companyName, link] = await Promise.all([
      getWorkspaceEmailBranding(row.workspaceId),
      companyNameOf(row.workspaceId),
      issueCandidateLink(db, {
        workspaceId: row.workspaceId,
        purpose: "survey",
        candidateId: payload.candidateId,
        applicationId: payload.applicationId,
        ttlMs: LINK_TTL_MS,
      }),
    ]);
    const content = { variant: "survey" as const, locale: resolveEmailLocale(payload.recipientLocale), companyName };
    const delivered = await send({
      to: payload.recipientEmail,
      subject: candidateCareEmailSubject(content),
      react: createElement(CandidateCareEmail, {
        ...content,
        url: link.url,
        companyLogoUrl: branding.logoUrl ?? undefined,
        hideBranding: branding.hideBranding,
        accentColor: branding.primaryColor ?? undefined,
        socialLinks: branding.socialLinks,
      }),
      ...(await candidateOptions({ email: payload.recipientEmail, applicationId: payload.applicationId })),
    });
    if (!delivered) return fail("Email provider did not accept the survey invitation.");
    await markSent(delivered);
    return true;
  },
});
