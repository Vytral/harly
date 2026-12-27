import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { activityEvents, db, interviews, jobHiringTeam, type Interview } from "@harly/db";

import { notify } from "@/features/comms/notify";

import { loadInterviewPeople } from "./participants";

/** Within this long after a request, another one does not notify the team again. */
const RESCHEDULE_REQUEST_QUIET_MS = 10 * 60_000;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The candidate asks for another time and the team decides: from the portal, or
 * from the booking page when they may no longer change it themselves. The
 * caller holds the lock on the interview row and has checked whose it is.
 */
export async function askToReschedule(
  tx: Tx,
  input: {
    interview: Interview;
    candidateName: string;
    note: string | null;
    via: "portal" | "candidate";
  },
): Promise<void> {
  const { interview, candidateName, note } = input;
  const now = new Date();
  // A repeat request inside the quiet window keeps the latest note but tells
  // nobody again, so a candidate cannot flood the hiring team with notifications.
  const alreadyAsked =
    interview.rescheduleRequestedAt !== null &&
    now.getTime() - interview.rescheduleRequestedAt.getTime() < RESCHEDULE_REQUEST_QUIET_MS;
  await tx
    .update(interviews)
    .set({
      ...(alreadyAsked ? {} : { rescheduleRequestedAt: now }),
      rescheduleRequestNote: note,
      candidateConfirmedAt: null,
    })
    .where(eq(interviews.id, interview.id));
  if (alreadyAsked) return;

  const people = await loadInterviewPeople({
    workspaceId: interview.workspaceId,
    interviewId: interview.id,
    database: tx,
  });
  const team = await tx
    .select({ userId: jobHiringTeam.userId })
    .from(jobHiringTeam)
    .where(
      and(
        eq(jobHiringTeam.workspaceId, interview.workspaceId),
        eq(jobHiringTeam.jobId, interview.jobId),
        inArray(jobHiringTeam.role, ["recruiter", "hiring_manager"]),
      ),
    );
  const recipients = [...new Set([...people.map((p) => p.userId), ...team.map((m) => m.userId)])];
  await notify(
    {
      workspaceId: interview.workspaceId,
      actorUserId: null,
      surface: "portal",
      event: {
        kind: "team",
        type: "interview.update",
        applicationId: interview.applicationId,
        audience: { members: recipients },
        panel: people.map((p) => p.userId),
      },
      notificationType: "interview.reschedule_requested",
      title: `${candidateName} asked to reschedule`,
      body: note,
      href: `/dashboard/candidates/${interview.candidateId}?application=${interview.applicationId}`,
      metadata: { interviewId: interview.id },
      copy: {
        key: "interviewRescheduleRequested",
        values: { candidateName, job: interview.title ?? "" },
      },
      dedupeKey: `interview-reschedule-request:${interview.id}:${now.getTime()}`,
    },
    tx,
  );
  await tx.insert(activityEvents).values({
    workspaceId: interview.workspaceId,
    actorId: null,
    entityType: "application",
    entityId: interview.applicationId,
    type: "interview.reschedule_requested",
    metadata: { interviewId: interview.id, via: input.via, note },
  });
}
