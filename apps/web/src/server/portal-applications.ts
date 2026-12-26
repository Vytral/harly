import "server-only";

import { and, asc, desc, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import {
  activityEvents,
  applications,
  candidates,
  db,
  interviews,
  jobStages,
  jobs,
  offers,
  organization,
  user,
} from "@harly/db";

import { applyHiringTeamVisibility } from "@/features/portal/hiring-team-visibility";
import { cancellationDatesForCandidate } from "@/features/portal/rejection-visibility";

/**
 * Select shape for the interviews a candidate sees in their portal application
 * detail. Deliberately excludes `interviews.notes` , those are internal
 * evaluator notes and must never be exposed to the candidate (F1-20). The
 * candidate-facing `candidateMessage` is the one free-text field they do see.
 */
export const portalInterviewSelect = {
  id: interviews.id,
  title: interviews.title,
  type: interviews.type,
  mode: interviews.mode,
  status: interviews.status,
  scheduledAt: interviews.scheduledAt,
  durationMins: interviews.durationMins,
  location: interviews.location,
  meetingUrl: interviews.meetLink,
  candidateMessage: interviews.candidateMessage,
  candidateConfirmedAt: interviews.candidateConfirmedAt,
  rescheduleRequestedAt: interviews.rescheduleRequestedAt,
  interviewerName: user.name,
  interviewerImage: user.image,
} as const;

/**
 * The interviews of these applications as the candidate sees them, soonest
 * first, in a fixed number of queries. Interviewer names and photos are only
 * returned when the workspace shows the hiring team in the portal
 * (`portal_show_hiring_team`).
 *
 * `bookedAt`, `canceledAt` and `completedAt` are when those things happened,
 * from the activity log, not when the interview is due. A cancellation that
 * would give away a rejection the candidate has not been told about is left out
 * (`cancellationDatesForCandidate`).
 */
export async function listPortalInterviews(input: {
  workspaceId: string;
  candidateId: string;
  applicationIds: readonly string[];
  showHiringTeam: boolean;
}) {
  if (input.applicationIds.length === 0) return [];
  const rows = await db
    .select({
      ...portalInterviewSelect,
      applicationId: interviews.applicationId,
      createdAt: interviews.createdAt,
      updatedAt: interviews.updatedAt,
    })
    .from(interviews)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, interviews.candidateId),
        eq(candidates.workspaceId, interviews.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .leftJoin(user, eq(user.id, interviews.interviewerId))
    .where(
      and(
        eq(interviews.workspaceId, input.workspaceId),
        eq(interviews.candidateId, input.candidateId),
        inArray(interviews.applicationId, [...input.applicationIds]),
      ),
    )
    .orderBy(asc(interviews.scheduledAt));
  if (rows.length === 0) return [];

  const events = await db
    .select({
      type: activityEvents.type,
      interviewId: sql<string | null>`${activityEvents.metadata}->>'interviewId'`,
      createdAt: activityEvents.createdAt,
    })
    .from(activityEvents)
    .where(
      and(
        eq(activityEvents.workspaceId, input.workspaceId),
        eq(activityEvents.entityType, "application"),
        inArray(activityEvents.entityId, [...new Set(rows.map((row) => row.applicationId))]),
        inArray(activityEvents.type, ["interview.scheduled", "interview.canceled", "interview.completed"]),
      ),
    );
  const eventAt = new Map(events.map((event) => [`${event.type}:${event.interviewId}`, event.createdAt]));

  // Interviews from before the activity log fall back to the row's own dates.
  const canceled = rows
    .filter((row) => row.status === "canceled")
    .map((row) => ({
      id: row.id,
      applicationId: row.applicationId,
      canceledAt: eventAt.get(`interview.canceled:${row.id}`) ?? row.updatedAt,
    }));
  const shownAt = await cancellationDatesForCandidate(input.workspaceId, canceled);
  const canceledAt = new Map(canceled.map((row, index) => [row.id, shownAt[index] ?? null]));

  const visible = rows.flatMap(({ createdAt, updatedAt, ...row }) => {
    const isCanceled = row.status === "canceled";
    if (isCanceled && !canceledAt.get(row.id)) return [];
    const endedAt = new Date(row.scheduledAt.getTime() + row.durationMins * 60_000);
    const markedAt = eventAt.get(`interview.completed:${row.id}`) ?? updatedAt;
    return [
      {
        ...row,
        meetingUrl: isCanceled ? null : row.meetingUrl,
        bookedAt: eventAt.get(`interview.scheduled:${row.id}`) ?? createdAt,
        canceledAt: canceledAt.get(row.id) ?? null,
        // It took place when it ended, unless the team closed it early.
        completedAt: row.status !== "completed" ? null : endedAt < markedAt ? endedAt : markedAt,
      },
    ];
  });
  return applyHiringTeamVisibility(visible, input.showHiringTeam);
}

export type PortalInterview = Awaited<ReturnType<typeof listPortalInterviews>>[number];

export async function getPortalApplicationStage(
  currentStageId: string | null,
) {
  if (!currentStageId) return undefined;
  const [stage] = await db
    .select({ id: jobStages.id, name: jobStages.name, order: jobStages.order })
    .from(jobStages)
    .where(eq(jobStages.id, currentStageId))
    .limit(1);
  return stage;
}

export async function getPortalApplicationRow(applicationId: string) {
  const [row] = await db
    .select({
      id: applications.id,
      status: applications.status,
      currentStageId: applications.currentStageId,
      jobId: applications.jobId,
      workspaceId: applications.workspaceId,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, applications.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .where(eq(applications.id, applicationId))
    .limit(1);
  return row;
}

/** The job's current pipeline for the candidate progress view (archived excluded). */
export async function getPortalJobStages(jobId: string) {
  return db
    .select({ id: jobStages.id, name: jobStages.name, order: jobStages.order })
    .from(jobStages)
    .where(and(eq(jobStages.jobId, jobId), isNull(jobStages.archivedAt)))
    .orderBy(asc(jobStages.order));
}

export async function getPortalOrganizationName(workspaceId: string) {
  const [row] = await db
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  return row?.name;
}

/** How the candidate answers the offer: by signing it, or not at all in the portal. */
export type PortalOfferSigning = "none" | "native" | "docuseal";

/**
 * The latest offer of each of the candidate's applications, whatever the
 * delivery channel. `sent` is actionable; accepted, declined and expired are surfaced
 * as the outcome. Drafts, offers waiting for approval and withdrawn offers are
 * never shown. Scoped to the candidate's own application in the workspace.
 *
 * `signing` says what the candidate can do: `native`/`docuseal` offers are
 * accepted by signing; `none` offers (plain email channel) can be read and
 * declined, and the team records the acceptance.
 */
export async function listPortalOffers(input: {
  applicationIds: readonly string[];
  candidateId: string;
  workspaceId: string;
}) {
  if (input.applicationIds.length === 0) return [];
  const rows = await db
    .selectDistinctOn([offers.applicationId], {
      id: offers.id,
      applicationId: offers.applicationId,
      status: offers.status,
      title: offers.title,
      salaryAmount: offers.salaryAmount,
      currency: offers.currency,
      salaryPeriod: offers.salaryPeriod,
      equity: offers.equity,
      startDate: offers.startDate,
      notes: offers.notes,
      esignSubmissionId: offers.esignSubmissionId,
      signatureEnvelopeRefId: offers.signatureEnvelopeRefId,
      expiresAt: offers.expiresAt,
      decidedAt: offers.decidedAt,
      createdAt: offers.createdAt,
    })
    .from(offers)
    .innerJoin(
      applications,
      and(
        eq(applications.id, offers.applicationId),
        eq(applications.workspaceId, offers.workspaceId),
        eq(applications.candidateId, offers.candidateId),
      ),
    )
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, offers.candidateId),
        eq(candidates.workspaceId, offers.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .where(
      and(
        eq(offers.workspaceId, input.workspaceId),
        inArray(offers.applicationId, [...input.applicationIds]),
        eq(offers.candidateId, input.candidateId),
        exists(
          db
            .select({ id: jobs.id })
            .from(jobs)
            .where(
              and(
                eq(jobs.id, offers.jobId),
                eq(jobs.workspaceId, input.workspaceId),
                isNull(jobs.deletedAt),
              ),
            ),
        ),
        inArray(offers.status, ["sent", "accepted", "declined", "expired"]),
      ),
    )
    .orderBy(offers.applicationId, desc(offers.createdAt));
  return rows.map((offer) => {
    const signing: PortalOfferSigning = !offer.esignSubmissionId
      ? "none"
      : offer.esignSubmissionId.startsWith("native:")
        ? "native"
        : "docuseal";
    return { ...offer, signing };
  });
}

/** `listPortalOffers` for a single application. */
export async function getPortalApplicationOffer(input: {
  applicationId: string;
  candidateId: string;
  workspaceId: string;
}) {
  const { applicationId, ...scope } = input;
  const [offer] = await listPortalOffers({ ...scope, applicationIds: [applicationId] });
  return offer;
}
