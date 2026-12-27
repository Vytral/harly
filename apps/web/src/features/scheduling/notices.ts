import "server-only";

import { eq, inArray } from "drizzle-orm";

import { db, organization, user } from "@harly/db";

import type { CommsDatabase } from "@/features/comms/decide";
import { enqueueTeamEmail } from "@/features/comms/enqueue-team-email";
import { notify } from "@/features/comms/notify";
import { createLogger } from "@/lib/logger";
import { getHarlyPublicOrigin } from "@/lib/public-origin";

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

/** How long the in-app notice has to be read before the email follows. */
export const TIMES_NEEDED_EMAIL_DELAY_MS = 5 * 60_000;

/**
 * The team must offer other times: the candidate wrote that none suits
 * (`candidate_note`), or a reminder found nothing left to offer (`no_slots`).
 * The email is held back and dropped at delivery when the notice was read.
 */
export async function notifyTimesNeeded(
  subject: Subject & { noteAt: Date; reason?: "candidate_note" | "no_slots" },
): Promise<void> {
  const reason = subject.reason ?? "candidate_note";
  const dedupeKey = `invitation:${subject.invitationId}:${reason === "no_slots" ? "no-slots" : "times"}:${subject.noteAt.getTime()}`;
  try {
    const decision = await notify({
      workspaceId: subject.workspaceId,
      event: {
        kind: "team",
        type: "interview.times_needed",
        applicationId: subject.applicationId,
        audience: subject.createdById ? { also: [subject.createdById] } : undefined,
      },
      actorUserId: null,
      surface: "dashboard",
      dedupeKey,
      notificationType: "interview.times_needed",
      copy: {
        key: reason === "no_slots" ? "interviewNoTimesLeft" : "interviewTimesNeeded",
        values: { candidateName: subject.candidateName, job: subject.jobTitle },
      },
      href: href(subject.candidateId),
      metadata: { applicationId: subject.applicationId },
    });
    const emailed = decision.team.filter((row) => row.email.mode !== "off");
    if (emailed.length === 0) return;
    const [workspace] = await db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, subject.workspaceId));
    const addresses = await db
      .select({ userId: user.id, email: user.email, name: user.name })
      .from(user)
      .where(inArray(user.id, emailed.map((row) => row.userId)));
    for (const to of addresses) {
      const mode = emailed.find((row) => row.userId === to.userId)!.email.mode;
      if (mode === "off") continue;
      await enqueueTeamEmail({
        workspaceId: subject.workspaceId,
        userId: to.userId,
        mode,
        about: {
          type: "interview.times_needed",
          applicationId: subject.applicationId,
          candidateId: subject.candidateId,
        },
        now: subject.noteAt,
        kind: "interview.times.needed",
        payload: {
          recipientUserId: to.userId,
          recipientEmail: to.email,
          recipientName: to.name ?? undefined,
          noticeKey: dedupeKey,
          invitationId: subject.invitationId,
          reason,
          candidateName: subject.candidateName,
          companyName: workspace?.name ?? "",
          jobTitle: subject.jobTitle,
          candidateUrl: `${getHarlyPublicOrigin()}${href(subject.candidateId)}`,
        },
        dedupeKey: `${dedupeKey}:${to.userId}`,
        notBefore: new Date(subject.noteAt.getTime() + TIMES_NEEDED_EMAIL_DELAY_MS),
      });
    }
  } catch (error) {
    log.error({ error, invitationId: subject.invitationId }, "times-needed notice failed");
  }
}

/** Nobody booked in time. Pass the transaction that expires it, so neither happens alone. */
export async function notifyExpired(
  subject: Subject & { expiresAt: Date },
  database: CommsDatabase,
): Promise<void> {
  await notify(
    {
      workspaceId: subject.workspaceId,
      event: {
        kind: "team",
        type: "interview.update",
        applicationId: subject.applicationId,
        recipients: subject.createdById ? [subject.createdById] : undefined,
      },
      actorUserId: null,
      surface: "dashboard",
      // A reopened link expires again, and is said again.
      dedupeKey: `invitation:${subject.invitationId}:expired:${subject.expiresAt.getTime()}`,
      notificationType: "interview.invitation_expired",
      copy: {
        key: "interviewInvitationExpired",
        values: { candidateName: subject.candidateName, job: subject.jobTitle },
      },
      href: href(subject.candidateId),
      metadata: { applicationId: subject.applicationId },
    },
    database,
  );
}

/** Harly stopped trying: `what` is `effects` or the provider that kept failing. */
export async function notifyEffectsFailed(
  subject: Subject & {
    interviewId: string;
    interviewerIds: string[];
    what: string;
    /** Sets one failure of a moved interview apart from the one before. */
    occurrence?: number;
  },
  database?: CommsDatabase,
): Promise<void> {
  const recipients = [
    ...new Set([...subject.interviewerIds, ...(subject.createdById ? [subject.createdById] : [])]),
  ];
  await notify(
    {
      workspaceId: subject.workspaceId,
      event: {
        kind: "team",
        type: "interview.update",
        applicationId: subject.applicationId,
        recipients,
        panel: subject.interviewerIds,
      },
      actorUserId: null,
      surface: "dashboard",
      dedupeKey: [`interview:${subject.interviewId}:sync-failed:${subject.what}`, subject.occurrence]
        .filter(Boolean)
        .join(":"),
      notificationType: "interview.effects_failed",
      copy: {
        key: subject.what === "effects" ? "interviewEffectsFailed" : "interviewSyncFailed",
        values: { candidateName: subject.candidateName, job: subject.jobTitle },
      },
      href: href(subject.candidateId),
      metadata: { interviewId: subject.interviewId, applicationId: subject.applicationId },
    },
    database,
  );
}
