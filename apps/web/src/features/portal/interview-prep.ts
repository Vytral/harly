import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { activityEvents, candidates, db, interviews, jobs, workspaceSettings } from "@harly/db";

import type { AccommodationContact } from "@/features/compliance/accommodation-contact";
import { getAccommodationContact } from "@/features/compliance/data";
import { interviewTypeTitle } from "@/features/interviews/shared";
import { listPortalBookings } from "@/features/scheduling/portal";
import { getPortalOrganizationName, listPortalInterviews } from "@/server/portal-applications";

import type { PortalInterviewItemData } from "./PortalInterviewItem";
import { selfServiceFor } from "./tasks";

export type InterviewPrepState = "upcoming" | "in_progress" | "past" | "completed" | "canceled" | "no_show";

export type InterviewPrep = {
  state: InterviewPrepState;
  /** An upcoming one whose time changed after it was booked. */
  moved: boolean;
  interview: PortalInterviewItemData;
  applicationId: string;
  jobTitle: string;
  orgName: string | null;
  accommodationContact: AccommodationContact | null;
};

function stateOf(
  interview: { status: PortalInterviewItemData["status"]; scheduledAt: Date; durationMins: number },
  now: Date,
): InterviewPrepState {
  if (interview.status !== "scheduled") return interview.status;
  if (interview.scheduledAt > now) return "upcoming";
  return interview.scheduledAt.getTime() + interview.durationMins * 60_000 > now.getTime() ? "in_progress" : "past";
}

/**
 * One interview as its candidate may see it, or null: not theirs, another
 * workspace, deleted or anonymized all answer as for one that does not exist.
 *
 * Everything returned reaches the candidate's browser. The interview comes from
 * `listPortalInterviews`, which selects no notes, brief or evaluation, and the
 * application's status is never read, so a held rejection cannot show.
 */
export async function loadInterviewPrep(
  session: { workspaceId: string; candidateId: string },
  interviewId: string,
  t: { interviews: Parameters<typeof interviewTypeTitle>[0]; now?: Date },
): Promise<InterviewPrep | null> {
  if (!z.uuid().safeParse(interviewId).success) return null;
  const [own] = await db
    .select({ applicationId: interviews.applicationId, jobTitle: jobs.title })
    .from(interviews)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, interviews.candidateId),
        eq(candidates.workspaceId, interviews.workspaceId),
        isNull(candidates.deletedAt),
        isNull(candidates.anonymizedAt),
      ),
    )
    .innerJoin(jobs, and(eq(jobs.id, interviews.jobId), isNull(jobs.deletedAt)))
    .where(
      and(
        eq(interviews.id, interviewId),
        eq(interviews.workspaceId, session.workspaceId),
        eq(interviews.candidateId, session.candidateId),
      ),
    )
    .limit(1);
  if (!own) return null;

  const now = t.now ?? new Date();
  const [settings] = await db
    .select({ showHiringTeam: workspaceSettings.portalShowHiringTeam })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, session.workspaceId))
    .limit(1);
  const [list, bookings, orgName] = await Promise.all([
    listPortalInterviews({
      ...session,
      applicationIds: [own.applicationId],
      showHiringTeam: settings?.showHiringTeam === true,
    }),
    listPortalBookings(session, [own.applicationId], now),
    getPortalOrganizationName(session.workspaceId),
  ]);
  const row = list.find((entry) => entry.id === interviewId);
  if (!row) return null;

  const state = stateOf(row, now);
  // Over or called off: no link, address, message or action leaves the server.
  const live = state === "upcoming" || state === "in_progress";
  const [moved] =
    state === "upcoming"
      ? await db
          .select({ id: activityEvents.id })
          .from(activityEvents)
          .where(
            and(
              eq(activityEvents.workspaceId, session.workspaceId),
              eq(activityEvents.entityType, "application"),
              eq(activityEvents.entityId, own.applicationId),
              eq(activityEvents.type, "interview.rescheduled"),
              sql`${activityEvents.metadata}->>'interviewId' = ${interviewId}`,
              // Only a change of time carries the times.
              sql`${activityEvents.metadata}->>'from' is not null`,
            ),
          )
          .limit(1)
      : [];

  return {
    state,
    moved: Boolean(moved),
    applicationId: own.applicationId,
    jobTitle: own.jobTitle,
    orgName: orgName ?? null,
    accommodationContact: live ? await getAccommodationContact(session.workspaceId) : null,
    // Field by field, so a new column in the list does not reach this page unseen.
    interview: {
      id: row.id,
      title: row.title ?? interviewTypeTitle(t.interviews, row.type),
      status: row.status,
      mode: row.mode,
      scheduledAt: row.scheduledAt,
      durationMins: row.durationMins,
      location: live ? row.location : null,
      meetingUrl: live ? row.meetingUrl : null,
      interviewerName: row.interviewerName,
      interviewerImage: row.interviewerImage,
      candidateMessage: live ? row.candidateMessage : null,
      candidateConfirmedAt: live ? row.candidateConfirmedAt : null,
      rescheduleRequestedAt: live ? row.rescheduleRequestedAt : null,
      selfService: state === "upcoming" ? selfServiceFor(row.id, bookings) : undefined,
    },
  };
}
