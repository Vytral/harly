import { and, eq, isNull } from "drizzle-orm";
import { createElement } from "react";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { CandidatePortalNotice, candidatePortalNoticeSubject } from "@harly/emails";
import { candidateRequests, candidates, offers, organization } from "@harly/db";

import { isSampleEmailAddress } from "@/features/sample-data/constants";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { findBlockingSuppression } from "@/lib/email/suppression";

import { byOffer } from "./locale";
import { optional, required } from "./payload";
import { appBaseUrl, recordOutboundConversation } from "./shared";
import { defineOutboxKind } from "./define";

/**
 * The team answered what a candidate asked about their offer. The answer is
 * read from the request at delivery, so an anonymized one is never sent.
 */
export default defineOutboxKind({
  kind: "offer.request.answered",
  localeRecipient: byOffer,
  payload: z.looseObject({
    offerId: required("Missing offerId in payload."),
    requestId: required("Missing requestId in payload."),
    recipientLocale: optional<string | null>(),
  }),
  async check({ row, database, fail, stale, skipSampleRecipient, failSuppressed }, payload) {
    const [found] = await database
      .select({
        kind: candidateRequests.kind,
        status: candidateRequests.status,
        answer: candidateRequests.answerNote,
        applicationId: candidateRequests.applicationId,
        jobTitle: offers.title,
        candidateId: candidates.id,
        email: candidates.email,
        companyName: organization.name,
      })
      .from(candidateRequests)
      .innerJoin(offers, eq(offers.id, candidateRequests.offerId))
      .innerJoin(
        candidates,
        and(eq(candidates.id, offers.candidateId), isNull(candidates.deletedAt), isNull(candidates.anonymizedAt)),
      )
      .innerJoin(organization, eq(organization.id, candidateRequests.workspaceId))
      .where(
        and(eq(candidateRequests.workspaceId, row.workspaceId), eq(candidateRequests.id, payload.requestId)),
      )
      .limit(1);
    if (!found || (found.status !== "approved" && found.status !== "declined")) {
      return { done: await stale("The request is no longer on record.") };
    }
    if (!found.email) return { done: await fail("The candidate does not have an email address.") };
    if (isSampleEmailAddress(found.email)) return { done: await skipSampleRecipient() };
    const blocked = await findBlockingSuppression(row.workspaceId, [found.email], "transactional");
    if (blocked) return { done: await failSuppressed(blocked.reason) };
    return { data: found };
  },
  async deliver({ row, send, markSent, fail, candidateOptions }, payload, request) {
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const content = {
      variant:
        request.status === "declined"
          ? ("offerDeclined" as const)
          : request.kind === "offer_accept_intent"
            ? ("offerConfirmed" as const)
            : ("offerReply" as const),
      locale: resolveEmailLocale(payload.recipientLocale),
      jobTitle: request.jobTitle,
      companyName: request.companyName,
    };
    const subject = candidatePortalNoticeSubject(content);
    const delivered = await send(
      {
        to: request.email,
        subject,
        react: createElement(CandidatePortalNotice, {
          ...content,
          message: request.answer ?? undefined,
          url: `${appBaseUrl().replace(/\/$/, "")}/portal/applications/${encodeURIComponent(request.applicationId)}`,
          companyLogoUrl: branding.logoUrl ?? undefined,
          hideBranding: branding.hideBranding,
          accentColor: branding.primaryColor ?? undefined,
          socialLinks: branding.socialLinks,
        }),
        ...(await candidateOptions({ email: request.email, applicationId: request.applicationId })),
      },
      row.actorId,
    );
    if (!delivered) return fail("Email provider did not accept the answer about the offer.");
    await markSent(delivered);
    await recordOutboundConversation({
      workspaceId: row.workspaceId,
      toEmail: request.email,
      subject,
      outboxRowId: row.id,
      delivered,
      candidateId: request.candidateId,
      applicationId: request.applicationId,
    });
    return true;
  },
});
