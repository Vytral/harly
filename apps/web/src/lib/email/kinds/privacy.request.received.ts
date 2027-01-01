import { createElement } from "react";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import {
  PrivacyRequestReceived,
  privacyRequestReceivedSubject,
} from "@harly/emails";

import { greetingName } from "@/lib/email/application-email";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";

import { byCandidateEmail } from "./locale";
import { optional, required } from "./payload";
import {
  findActiveCandidateIdByEmail,
  recordOutboundConversation,
} from "./shared";
import { defineOutboxKind } from "./define";

/** Acknowledges a candidate's erasure request, so they know it reached the team. */
export default defineOutboxKind({
  kind: "privacy.request.received",
  suppression: "transactional",
  localeRecipient: byCandidateEmail,
  payload: z.looseObject({
    candidateEmail: required("Missing candidateEmail in payload."),
    candidateName: optional(),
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
    const subject = privacyRequestReceivedSubject({
      companyName: branding.name,
      locale: recipientLocale,
    });
    const delivered = await send(
      {
        to: payload.candidateEmail,
        subject,
        react: createElement(PrivacyRequestReceived, {
          candidateName: greetingName(payload.candidateName),
          locale: recipientLocale,
          companyName: branding.name,
          companyLogoUrl: branding.logoUrl ?? undefined,
          hideBranding: branding.hideBranding,
          accentColor: branding.primaryColor ?? undefined,
          socialLinks: branding.socialLinks,
        }),
        ...(await candidateOptions({
          email: payload.candidateEmail,
          candidateId,
        })),
      },
      row.actorId,
    );
    if (!delivered) {
      return fail(
        "Email provider did not accept the privacy request acknowledgement.",
      );
    }
    await markSent(delivered);
    await recordOutboundConversation({
      workspaceId: row.workspaceId,
      toEmail: payload.candidateEmail,
      subject,
      outboxRowId: row.id,
      delivered,
      candidateId,
    });
    return true;
  },
});
