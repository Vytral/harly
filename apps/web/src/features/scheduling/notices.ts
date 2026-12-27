import "server-only";

import { notify } from "@/features/comms/notify";
import { createLogger } from "@/lib/logger";

/** What the team is told about invitations. A failed notice never fails the action. */

const log = createLogger("interview-invitations");

type Subject = {
  workspaceId: string;
  invitationId: string;
  applicationId: string;
  candidateId: string;
  candidateName: string;
  jobTitle: string;
  /** Who sent the invitation. */
  createdById: string | null;
};

const href = (candidateId: string) => `/dashboard/candidates/${candidateId}?tab=interviews`;

export async function notifyBooked(
  subject: Subject & { interviewId: string; interviewerIds: string[]; rejectionPending: boolean },
): Promise<void> {
  try {
    await notify({
      workspaceId: subject.workspaceId,
      event: {
        kind: "team",
        type: "interview.invite",
        applicationId: subject.applicationId,
        recipients: [
          ...new Set([...subject.interviewerIds, ...(subject.createdById ? [subject.createdById] : [])]),
        ],
        panel: subject.interviewerIds,
      },
      actorUserId: null,
      surface: "dashboard",
      dedupeKey: `invitation:${subject.invitationId}:booked:${subject.interviewId}`,
      notificationType: "interview.booked",
      copy: {
        key: subject.rejectionPending ? "interviewBookedRejectionPending" : "interviewBooked",
        values: { candidateName: subject.candidateName, job: subject.jobTitle },
      },
      href: href(subject.candidateId),
      metadata: { interviewId: subject.interviewId, applicationId: subject.applicationId },
    });
  } catch (error) {
    log.error({ error, invitationId: subject.invitationId }, "booking notice failed");
  }
}

/** The candidate moved or cancelled their own booking. Told once per change. */
export async function notifyCandidateChange(
  subject: Subject & {
    change: "moved" | "canceled";
    interviewId: string;
    /** The instant that identifies this change: the new time, or the one cancelled. */
    at: Date;
    revision: number;
    interviewerIds: string[];
    rejectionPending: boolean;
  },
): Promise<void> {
  const moved = subject.change === "moved";
  try {
    await notify({
      workspaceId: subject.workspaceId,
      event: {
        kind: "team",
        type: "interview.invite",
        applicationId: subject.applicationId,
        recipients: [
          ...new Set([...subject.interviewerIds, ...(subject.createdById ? [subject.createdById] : [])]),
        ],
        panel: subject.interviewerIds,
      },
      actorUserId: null,
      surface: "dashboard",
      dedupeKey: `invitation:${subject.invitationId}:${subject.change}:${subject.interviewId}:${subject.at.getTime()}:${subject.revision}`,
      notificationType: moved ? "interview.candidate_moved" : "interview.candidate_canceled",
      copy: {
        key: moved
          ? subject.rejectionPending
            ? "interviewMovedRejectionPending"
            : "interviewMovedByCandidate"
          : "interviewCanceledByCandidate",
        values: { candidateName: subject.candidateName, job: subject.jobTitle },
      },
      href: href(subject.candidateId),
      metadata: { interviewId: subject.interviewId, applicationId: subject.applicationId },
    });
  } catch (error) {
    log.error({ error, invitationId: subject.invitationId }, "change notice failed");
  }
}

/** The candidate wrote that no time suits, or asked for a new link. */
export async function notifyTimesNeeded(subject: Subject & { noteAt: Date }): Promise<void> {
  try {
    await notify({
      workspaceId: subject.workspaceId,
      event: {
        kind: "team",
        type: "interview.update",
        applicationId: subject.applicationId,
        audience: subject.createdById ? { also: [subject.createdById] } : undefined,
      },
      actorUserId: null,
      surface: "dashboard",
      dedupeKey: `invitation:${subject.invitationId}:times:${subject.noteAt.getTime()}`,
      notificationType: "interview.times_needed",
      copy: {
        key: "interviewTimesNeeded",
        values: { candidateName: subject.candidateName, job: subject.jobTitle },
      },
      href: href(subject.candidateId),
      metadata: { applicationId: subject.applicationId },
    });
  } catch (error) {
    log.error({ error, invitationId: subject.invitationId }, "times-needed notice failed");
  }
}
