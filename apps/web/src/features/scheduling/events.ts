import type { InterviewInvitation } from "@harly/db";

/** Ids and times only: no name, note or link travels with an invitation event. */
export function invitationEventPayload(
  invitation: Pick<InterviewInvitation, "id" | "applicationId" | "candidateId" | "jobId" | "expiresAt">,
) {
  return {
    invitationId: invitation.id,
    applicationId: invitation.applicationId,
    candidateId: invitation.candidateId,
    jobId: invitation.jobId,
    expiresAt: invitation.expiresAt.toISOString(),
  };
}
