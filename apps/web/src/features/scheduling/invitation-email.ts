import "server-only";

import { eq } from "drizzle-orm";

import { isDemoMode } from "@harly/config";
import { db, emailOutbox, type InterviewInvitation } from "@harly/db";

import { withDeliveryBudget } from "@/lib/email/delivery-budget";
import { enqueueEmailOutbox, processEmailOutbox } from "@/lib/email/outbox-processor";
import { resolveCandidateReplyTo } from "@/lib/email/reply-to";
import { createLogger } from "@/lib/logger";

import { bookingRulesSchema } from "./rules";

const log = createLogger("interview-invitation-email");

export const INVITATION_EMAIL_KIND = "interview.invitation";

/**
 * Queue the invitation and try to send it now. The link is not in the payload:
 * delivery builds it, so nobody with the outbox can book. `occurrence` makes a
 * repeated call send once. Returns false when it was not accepted yet.
 */
export async function queueInvitationEmail(input: {
  invitation: InterviewInvitation;
  candidate: { email: string; firstName: string; lastName: string };
  companyName: string;
  jobTitle: string;
  actorId: string;
  occurrence: string;
}): Promise<boolean> {
  const { invitation, candidate } = input;
  // The public demo sends no mail.
  if (isDemoMode()) return true;
  try {
    const rules = bookingRulesSchema.parse(invitation.rules);
    const outboxId = await enqueueEmailOutbox(
      invitation.workspaceId,
      INVITATION_EMAIL_KIND,
      {
        invitationId: invitation.id,
        tokenVersion: invitation.tokenVersion,
        candidateEmail: candidate.email,
        candidateName: `${candidate.firstName} ${candidate.lastName}`.trim(),
        companyName: input.companyName,
        jobTitle: input.jobTitle,
        interviewName: rules.publicName,
        interviewTypeId: rules.type,
        modeId: rules.mode,
        durationMins: rules.durationMins,
        candidateMessage: rules.candidateMessage,
        replyTo: await resolveCandidateReplyTo({
          workspaceId: invitation.workspaceId,
          applicationId: invitation.applicationId,
        }),
      },
      `interview-invitation:${invitation.id}:${invitation.tokenVersion}:${input.occurrence}`,
      input.actorId,
    );
    await withDeliveryBudget(processEmailOutbox({ ids: [outboxId], workspaceId: invitation.workspaceId }));
    const [row] = await db
      .select({ status: emailOutbox.status })
      .from(emailOutbox)
      .where(eq(emailOutbox.id, outboxId));
    return row?.status === "sent";
  } catch (error) {
    log.error({ error, invitationId: invitation.id }, "invitation email failed");
    return false;
  }
}
