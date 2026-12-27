import "server-only";

import { and, eq } from "drizzle-orm";

import {
  applications,
  candidates,
  db,
  interviewInvitations,
  interviews,
  jobs,
  organization,
  type Interview,
  type InterviewInvitation,
} from "@harly/db";

import { rejectionHold } from "@/features/comms/rejection-hold";

/**
 * THE rule for what a candidate may learn about an invitation. Every
 * candidate-facing read, write and email goes through it, so none of them can
 * give away a rejection that is being held: while one is, the application
 * counts as active here.
 */

export type CandidateInvitationState = "open" | "booked" | "cancelled" | "expired" | "closed";

export type InvitationContext = {
  invitation: InvitationRow;
  applicationStatus: string;
  /** A rejection the candidate has not been told about yet. */
  held: boolean;
  candidate: {
    firstName: string;
    lastName: string;
    email: string;
    preferredEmailLocale: string | null;
    deletedAt: Date | null;
    anonymizedAt: Date | null;
  };
  job: { title: string; status: string; deletedAt: Date | null };
  companyName: string;
  interview: Interview | null;
};

type InvitationRow = InterviewInvitation;

export function candidateInvitationState(
  context: InvitationContext,
  now: Date = new Date(),
): CandidateInvitationState {
  const { invitation, candidate, job, interview } = context;
  if (candidate.deletedAt || candidate.anonymizedAt || job.deletedAt) return "closed";
  if (context.applicationStatus !== "active" && !context.held) return "closed";
  if (invitation.status === "revoked") return "closed";
  if (invitation.status === "booked") {
    if (!interview) return "closed";
    const endsAt = interview.scheduledAt.getTime() + interview.durationMins * 60_000;
    if (endsAt <= now.getTime()) return "closed";
    if (interview.status === "scheduled") return "booked";
    // "manual" on a booked invitation: the candidate cancelled and may not rebook.
    // An interview the team cancelled leaves the link closed.
    return interview.status === "canceled" && invitation.closeReason === "manual" ? "cancelled" : "closed";
  }
  if (job.status === "closed") return "closed";
  if (invitation.status === "expired" || invitation.expiresAt <= now) return "expired";
  return "open";
}

/** Inside a transaction pass it as `database`, so it reads on that connection. */
export async function loadInvitationContext(
  invitationId: string,
  database: Pick<typeof db, "select" | "execute"> = db,
): Promise<InvitationContext | null> {
  const [row] = await database
    .select({
      invitation: interviewInvitations,
      applicationStatus: applications.status,
      candidate: {
        firstName: candidates.firstName,
        lastName: candidates.lastName,
        email: candidates.email,
        preferredEmailLocale: candidates.preferredEmailLocale,
        deletedAt: candidates.deletedAt,
        anonymizedAt: candidates.anonymizedAt,
      },
      job: { title: jobs.title, status: jobs.status, deletedAt: jobs.deletedAt },
      companyName: organization.name,
    })
    .from(interviewInvitations)
    .innerJoin(applications, eq(applications.id, interviewInvitations.applicationId))
    .innerJoin(candidates, eq(candidates.id, interviewInvitations.candidateId))
    .innerJoin(jobs, eq(jobs.id, interviewInvitations.jobId))
    .innerJoin(organization, eq(organization.id, interviewInvitations.workspaceId))
    .where(eq(interviewInvitations.id, invitationId))
    .limit(1);
  if (!row) return null;
  const { workspaceId, applicationId, interviewId } = row.invitation;
  const held =
    row.applicationStatus === "rejected" &&
    (await rejectionHold({ applicationId, workspaceId }, database as typeof db)) !== null;
  const [interview] = interviewId
    ? await database
        .select()
        .from(interviews)
        .where(and(eq(interviews.workspaceId, workspaceId), eq(interviews.id, interviewId)))
        .limit(1)
    : [];
  return { ...row, held, interview: interview ?? null };
}
