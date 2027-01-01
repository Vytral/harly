import { createElement } from "react";
import { z } from "zod";
import { and, eq } from "drizzle-orm";

import { resolveEmailLocale } from "@harly/config/email-locale";
import { interviewInvitations, member, notifications } from "@harly/db";
import { InterviewTimesNeeded, interviewTimesNeededSubject } from "@harly/emails";

import { teamEmailMask } from "@/features/comms/team-mask";
import { loadTeamMemberEmailLocale } from "@/lib/email/application-email";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";

import { optional, required } from "./payload";
import { defineOutboxKind } from "./define";

const INCOMPLETE = "Missing recipient or context.";

/**
 * To a teammate: a candidate is waiting for other interview times. Queued with
 * a delay, and not sent when the in-app notice was read in the meantime.
 */
export default defineOutboxKind({
  kind: "interview.times.needed",
  payload: z.looseObject({
    recipientUserId: required(INCOMPLETE),
    recipientEmail: required(INCOMPLETE),
    recipientName: optional(),
    noticeKey: required(INCOMPLETE),
    invitationId: required(INCOMPLETE),
    reason: required<"candidate_note" | "no_slots">(INCOMPLETE),
    candidateName: required(INCOMPLETE),
    companyName: required(INCOMPLETE),
    jobTitle: required(INCOMPLETE),
    candidateUrl: required(INCOMPLETE),
  }),
  async check({ row, database, cancel }, payload) {
    const [invitation] = await database
      .select({ status: interviewInvitations.status })
      .from(interviewInvitations)
      .where(
        and(
          eq(interviewInvitations.workspaceId, row.workspaceId),
          eq(interviewInvitations.id, payload.invitationId),
        ),
      );
    if (invitation?.status !== "open" && invitation?.status !== "expired") {
      return { done: await cancel("The invitation no longer waits for times.") };
    }
    const [membership] = await database
      .select({ id: member.id })
      .from(member)
      .where(
        and(
          eq(member.organizationId, row.workspaceId),
          eq(member.userId, payload.recipientUserId),
          eq(member.status, "active"),
        ),
      );
    if (!membership) return { done: await cancel("No longer a member.") };
    const [notice] = await database
      .select({ readAt: notifications.readAt })
      .from(notifications)
      .where(
        and(
          eq(notifications.workspaceId, row.workspaceId),
          eq(notifications.userId, payload.recipientUserId),
          eq(notifications.dedupeKey, payload.noticeKey),
        ),
      );
    if (notice?.readAt) return { done: await cancel("The notice was read in Harly.") };
    return { data: true };
  },
  async deliver({ row, database, send, markSent, fail, options }, payload) {
    const locale = resolveEmailLocale(
      await loadTeamMemberEmailLocale(payload.recipientEmail, database),
    );
    const branding = await getWorkspaceEmailBranding(row.workspaceId);
    const mask = await teamEmailMask({ workspaceId: row.workspaceId, locale, database });
    const candidateName = mask ? mask.hidden : payload.candidateName;
    const delivered = await send(
      {
        to: payload.recipientEmail,
        subject: interviewTimesNeededSubject({ candidateName, locale }),
        react: createElement(InterviewTimesNeeded, {
          locale,
          reason: payload.reason,
          recipientName: payload.recipientName,
          companyName: payload.companyName,
          companyLogoUrl: branding.logoUrl ?? undefined,
          hideBranding: branding.hideBranding,
          accentColor: branding.primaryColor ?? undefined,
          socialLinks: branding.socialLinks,
          candidateName,
          jobTitle: payload.jobTitle,
          candidateUrl: payload.candidateUrl,
        }),
        ...options(),
      },
      row.actorId,
    );
    if (!delivered) return fail("Email provider did not accept the email.");
    await markSent(delivered);
    return true;
  },
});
