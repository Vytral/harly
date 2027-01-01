import { createElement } from "react";
import { z } from "zod";
import { and, eq } from "drizzle-orm";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { candidates, db } from "@harly/db";
import { CustomTemplateEmail } from "@harly/emails";

import { teamEmailMask } from "@/features/comms/team-mask";
import { templateHtmlToPlainText } from "@/features/email-templates/plain-text";
import { sanitizeTemplateHtml } from "@/features/email-templates/template-html.server";
import { loadTeamMemberEmailLocale } from "@/lib/email/application-email";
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
/** Null when the email goes to the candidate, or names may be shown. */
async function teammateMask(
  workspaceId: string,
  payload: { to: string; candidateId?: string | null },
) {
  if (!payload.candidateId) return null;
  const [candidate] = await db
    .select({ firstName: candidates.firstName, lastName: candidates.lastName, email: candidates.email })
    .from(candidates)
    .where(and(eq(candidates.workspaceId, workspaceId), eq(candidates.id, payload.candidateId)))
    .limit(1);
  if (!candidate || candidate.email?.toLowerCase() === payload.to.toLowerCase()) return null;
  return teamEmailMask({
    workspaceId,
    locale: resolveEmailLocale(await loadTeamMemberEmailLocale(payload.to, db)),
    candidateId: payload.candidateId,
  });
}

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
    let bodyHtml = sanitizeTemplateHtml(payload.bodyHtml);
    let subject = payload.subject;
    // A step may write to a teammate about the candidate.
    const mask = await teammateMask(row.workspaceId, payload);
    if (mask) {
      subject = mask.scrub(subject);
      bodyHtml = mask.scrub(bodyHtml);
    }
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const delivered = await send(
      {
        to: payload.to,
        subject,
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
      subject,
      delivered,
      textBody: templateHtmlToPlainText(bodyHtml),
      outboxRowId: row.id,
      candidateId: payload.candidateId,
    });
    return true;
  },
});
