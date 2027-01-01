import { createElement } from "react";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { OfferWithdrawn, offerWithdrawnSubject } from "@harly/emails";

import { greetingName } from "@/lib/email/application-email";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";

import { byCandidateEmail } from "./locale";
import { optional, required } from "./payload";
import {
  findActiveCandidateIdByEmail,
  recordOutboundConversation,
} from "./shared";
import { defineOutboxKind } from "./define";

const INCOMPLETE = "Missing withdrawn-offer email recipient or context.";
export default defineOutboxKind({
  kind: "offer.withdrawn",
  suppression: "transactional",
  localeRecipient: byCandidateEmail,
  payload: z.looseObject({
    candidateEmail: required(INCOMPLETE),
    candidateName: optional(),
    companyName: required(INCOMPLETE),
    jobTitle: required(INCOMPLETE),
    recipientLocale: optional<string | null>(),
  }),
  async check({ row, fail }, payload) {
    const candidateId = await findActiveCandidateIdByEmail(
      row.workspaceId,
      payload.candidateEmail,
    );
    if (!candidateId) {
      return { done: await fail("The candidate is no longer active.") };
    }
    return { data: { candidateId } };
  },
  async deliver(
    { row, send, markSent, fail, candidateOptions },
    payload,
    { candidateId },
  ) {
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const recipientLocale = resolveEmailLocale(payload.recipientLocale);
    const withdrawnSubject = offerWithdrawnSubject({
      companyName: payload.companyName,
      jobTitle: payload.jobTitle,
      locale: recipientLocale,
    });
    const delivered = await send(
      {
        to: payload.candidateEmail,
        subject: withdrawnSubject,
        react: createElement(OfferWithdrawn, {
          candidateName: greetingName(payload.candidateName),
          companyName: payload.companyName,
          companyLogoUrl: branding.logoUrl ?? undefined,
          hideBranding: branding.hideBranding,
          accentColor: branding.primaryColor ?? undefined,
          socialLinks: branding.socialLinks,
          jobTitle: payload.jobTitle,
          locale: recipientLocale,
        }),
        ...(await candidateOptions({
          email: payload.candidateEmail,
          candidateId,
        })),
      },
      row.actorId,
    );
    if (!delivered) {
      return fail("Email provider did not accept the withdrawn-offer email.");
    }
    await markSent(delivered);
    await recordOutboundConversation({
      workspaceId: row.workspaceId,
      toEmail: payload.candidateEmail,
      subject: withdrawnSubject,
      outboxRowId: row.id,
      delivered,
      candidateId,
    });
    return true;
  },
});
