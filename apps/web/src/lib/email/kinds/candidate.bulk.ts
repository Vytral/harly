import { createElement } from "react";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { CustomTemplateEmail } from "@harly/emails";

import { templateHtmlToPlainText } from "@/features/email-templates/plain-text";
import { sanitizeTemplateHtml } from "@/features/email-templates/template-html.server";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { unsubscribeFooterHtml } from "@/lib/email/unsubscribe-token";

import { byCandidateEmail } from "./locale";
import { optional, required } from "./payload";
import {
  hasActiveCandidateRecipientById,
  recordOutboundConversation,
} from "./shared";
import { defineOutboxKind } from "./define";

const INCOMPLETE = "Bulk email payload is incomplete.";
/**
 * A message a recruiter composed for one or many candidates (bulk email). The
 * subject and body were filled in per candidate when the row was queued, so
 * this only wraps and sends them. The body is sanitized again here.
 */
export default defineOutboxKind({
  kind: "candidate.bulk",
  suppression: "bulk",
  localeRecipient: byCandidateEmail,
  payload: z.looseObject({
    candidateEmail: required(INCOMPLETE),
    candidateId: required(INCOMPLETE),
    applicationId: optional<string | null>(),
    subject: required(INCOMPLETE),
    bodyHtml: required(INCOMPLETE),
    recipientLocale: optional<string | null>(),
  }),
  async check({ row, fail }, payload) {
    if (
      !(await hasActiveCandidateRecipientById(
        row.workspaceId,
        payload.candidateId,
      ))
    ) {
      return { done: await fail("The candidate is no longer active.") };
    }
    return { data: undefined };
  },
  async deliver({ row, send, markSent, fail, candidateOptions }, payload) {
    const bodyHtml = sanitizeTemplateHtml(payload.bodyHtml);
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const delivered = await send(
      {
        to: payload.candidateEmail,
        subject: payload.subject,
        react: createElement(CustomTemplateEmail, {
          bodyHtml: `${bodyHtml}${unsubscribeFooterHtml({ workspaceId: row.workspaceId, email: payload.candidateEmail, locale: payload.recipientLocale })}`,
          locale: resolveEmailLocale(payload.recipientLocale),
          companyName: branding.name || "Harly",
          companyLogoUrl: branding.logoUrl ?? undefined,
          hideBranding: branding.hideBranding,
          accentColor: branding.primaryColor ?? undefined,
          socialLinks: branding.socialLinks,
        }),
        ...(await candidateOptions({
          email: payload.candidateEmail,
          applicationId: payload.applicationId,
          candidateId: payload.candidateId,
        })),
      },
      row.actorId,
    );
    if (!delivered) {
      return fail("Email was not sent.");
    }
    await markSent(delivered);
    await recordOutboundConversation({
      workspaceId: row.workspaceId,
      toEmail: payload.candidateEmail,
      subject: payload.subject,
      delivered,
      textBody: templateHtmlToPlainText(bodyHtml),
      outboxRowId: row.id,
      candidateId: payload.candidateId,
      applicationId: payload.applicationId,
    });
    return true;
  },
});
