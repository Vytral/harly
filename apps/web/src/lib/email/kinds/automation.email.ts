import { createElement } from "react";
import { z } from "zod";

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

const INCOMPLETE = "Automation email payload is incomplete.";
export default defineOutboxKind({
  kind: "automation.email",
  suppression: "bulk",
  localeRecipient: (payload) =>
    byCandidateEmail(payload) ??
    (typeof payload.to === "string" ? { email: payload.to } : null),
  payload: z.looseObject({
    to: required(INCOMPLETE),
    subject: required(INCOMPLETE),
    bodyHtml: required(INCOMPLETE),
    candidateId: optional<string | null>(),
    companyName: optional(),
    recipientLocale: optional<string | null>(),
  }),
  async check({ row, fail }, payload) {
    if (
      payload.candidateId &&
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
    // Rows queued before the producer sanitized (or by any other producer) are
    // sanitized again here: this is the last step before HTML reaches a candidate.
    const bodyHtml = sanitizeTemplateHtml(payload.bodyHtml);
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const delivered = await send(
      {
        to: payload.to,
        subject: payload.subject,
        react: createElement(CustomTemplateEmail, {
          bodyHtml: `${bodyHtml}${unsubscribeFooterHtml({ workspaceId: row.workspaceId, email: payload.to, locale: payload.recipientLocale })}`,
          locale: payload.recipientLocale,
          companyName: payload.companyName || branding.name || "Harly",
          companyLogoUrl: branding.logoUrl ?? undefined,
          hideBranding: branding.hideBranding,
          accentColor: branding.primaryColor ?? undefined,
          socialLinks: branding.socialLinks,
        }),
        ...(await candidateOptions({
          email: payload.to,
          candidateId: payload.candidateId,
        })),
      },
      row.actorId ?? undefined,
    );
    if (!delivered) {
      return fail("Email was not sent.");
    }
    await markSent(delivered);
    await recordOutboundConversation({
      workspaceId: row.workspaceId,
      toEmail: payload.to,
      subject: payload.subject,
      delivered,
      textBody: templateHtmlToPlainText(bodyHtml),
      outboxRowId: row.id,
      candidateId: payload.candidateId,
    });
    return true;
  },
});
