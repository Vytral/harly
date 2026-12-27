import { createElement } from "react";
import { z } from "zod";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { InterviewInvitation, interviewInvitationSubject } from "@harly/emails";

import { interviewModeTitle, interviewTypeTitle } from "@/features/interviews/shared";
import { candidateInvitationState, loadInvitationContext } from "@/features/scheduling/candidate-state";
import { invitationUrl } from "@/features/scheduling/token";
import { translatorFor } from "@/i18n/translator";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";

import { byCandidateEmail } from "./locale";
import { optional, required } from "./payload";
import { hasActiveCandidateRecipient, recordOutboundConversation } from "./shared";
import { defineOutboxKind } from "./define";

const INCOMPLETE = "Missing interview invitation recipient or context.";

/** The link to pick an interview time. It is signed here, never queued. */
export default defineOutboxKind({
  kind: "interview.invitation",
  suppression: "transactional",
  localeRecipient: byCandidateEmail,
  payload: z.looseObject({
    invitationId: required(INCOMPLETE),
    tokenVersion: z.number().int(),
    candidateEmail: required(INCOMPLETE),
    candidateName: optional(),
    companyName: required(INCOMPLETE),
    jobTitle: required(INCOMPLETE),
    interviewName: optional<string | null>(),
    interviewTypeId: optional(),
    modeId: optional(),
    durationMins: optional<number>(),
    candidateMessage: optional<string | null>(),
    replyTo: optional<string | null>(),
    recipientLocale: optional<string | null>(),
    reminder: optional<boolean>(),
  }),
  async check({ row, fail, cancel }, payload) {
    if (!(await hasActiveCandidateRecipient(row.workspaceId, payload.candidateEmail))) {
      return { done: await fail("The candidate is no longer active.") };
    }
    const context = await loadInvitationContext(payload.invitationId);
    // Judged by the candidate's rule: a held rejection still gets the email.
    if (
      !context ||
      context.invitation.workspaceId !== row.workspaceId ||
      context.invitation.tokenVersion !== payload.tokenVersion ||
      candidateInvitationState(context) !== "open"
    ) {
      return { done: await cancel("The invitation is no longer open.") };
    }
    if (payload.reminder && context.invitation.noteAt) {
      return { done: await cancel("The candidate has answered.") };
    }
    return { data: { expiresAt: context.invitation.expiresAt } };
  },
  async deliver({ row, send, markSent, fail, candidateOptions }, payload, { expiresAt }) {
    const locale = resolveEmailLocale(payload.recipientLocale);
    const labels = translatorFor(locale, "labels.interviews");
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const subject = interviewInvitationSubject({
      companyName: payload.companyName,
      jobTitle: payload.jobTitle,
      locale,
      reminder: payload.reminder,
    });
    const delivered = await send(
      {
        to: payload.candidateEmail,
        subject,
        react: createElement(InterviewInvitation, {
          candidateName: (payload.candidateName ?? "").trim().split(/\s+/)[0] ?? "",
          locale,
          reminder: payload.reminder,
          companyName: payload.companyName,
          companyLogoUrl: branding.logoUrl ?? undefined,
          hideBranding: branding.hideBranding,
          accentColor: branding.primaryColor ?? undefined,
          socialLinks: branding.socialLinks,
          jobTitle: payload.jobTitle,
          interviewName: payload.interviewName || interviewTypeTitle(labels, payload.interviewTypeId ?? ""),
          mode: interviewModeTitle(labels, payload.modeId ?? "video"),
          duration: `${payload.durationMins ?? 60} min`,
          bookingUrl: invitationUrl(payload.invitationId, payload.tokenVersion),
          // A day only: the candidate's time zone is not known yet.
          until: new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(expiresAt),
          candidateMessage: payload.candidateMessage ?? undefined,
        }),
        ...(await candidateOptions({ email: payload.candidateEmail, replyTo: payload.replyTo })),
      },
      row.actorId,
    );
    if (!delivered) return fail("Email provider did not accept the invitation.");
    await markSent(delivered);
    await recordOutboundConversation({
      workspaceId: row.workspaceId,
      toEmail: payload.candidateEmail,
      subject,
      outboxRowId: row.id,
      // The rendered text holds the booking link, which only the candidate
      // and whoever manages interviews may have.
      delivered: { ...delivered, text: undefined as unknown as string },
      textBody: subject,
    });
    return true;
  },
});
