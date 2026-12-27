import "server-only";

import { and, asc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";

import {
  activityEvents,
  applicationStageHistory,
  applications,
  candidates,
  db,
  documentRequests,
  effectiveStageKind,
  interviews,
  jobStages,
  mailMessages,
  mailThreads,
  offers,
  workspaceSettings,
} from "@harly/db";

import { portalMessagesEnabled } from "@/features/candidate-messages/portal-thread";

import { candidateSteps, candidateVisibleStageId, type PortalStage } from "./application-progress";
import { previousEmails } from "./email-history";
import { isMailOfCandidate } from "./mail-visibility";

/**
 * When something last happened that the candidate can see. Never
 * `applications.updatedAt`, which also moves for the team's own work (an owner
 * assigned, a card reordered): it is built from the application, the steps and
 * status shown, the portal conversation, interviews, offers and document
 * requests, and nothing else.
 */

export type CandidateApplicationDates = {
  /** When the status they see began. */
  statusChangedAt: Date;
  /** The latest thing they can see. */
  lastUpdateAt: Date;
};

const OUTCOME_KINDS = new Set(["rejected", "withdrawn"]);
const SHOWN_OFFERS = ["sent", "accepted", "declined", "expired"] as const;

export async function candidateApplicationDates(
  workspaceId: string,
  /** Masked: the status the candidate sees. */
  rows: ReadonlyArray<{ id: string; status: string }>,
  /** When they were told of a rejection that had waited. */
  noticeAt: ReadonlyMap<string, Date> = new Map(),
): Promise<Map<string, CandidateApplicationDates>> {
  const result = new Map<string, CandidateApplicationDates>();
  if (rows.length === 0) return result;
  const ids = rows.map((row) => row.id);

  const [stored, events, history, offerRows, requests, interviewRows, messagesOn, [settings]] = await Promise.all([
    db
      .select({
        id: applications.id,
        candidateId: applications.candidateId,
        jobId: applications.jobId,
        appliedAt: applications.appliedAt,
        rejectedAt: applications.rejectedAt,
        email: candidates.email,
      })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .where(and(eq(applications.workspaceId, workspaceId), inArray(applications.id, ids))),
    db
      .select({
        applicationId: activityEvents.entityId,
        type: activityEvents.type,
        createdAt: activityEvents.createdAt,
        interviewId: sql<string | null>`${activityEvents.metadata}->>'interviewId'`,
        undone: sql<boolean>`${activityEvents.metadata}->>'undoneAt' is not null`,
      })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.workspaceId, workspaceId),
          eq(activityEvents.entityType, "application"),
          inArray(activityEvents.entityId, ids),
          inArray(activityEvents.type, [
            "application.hired",
            "application.rejected",
            "application.withdrawn",
            "application.reactivated",
            "interview.scheduled",
            "interview.rescheduled",
            "interview.canceled",
            "interview.completed",
          ]),
        ),
      ),
    db
      .select({
        applicationId: applicationStageHistory.applicationId,
        fromStageId: applicationStageHistory.fromStageId,
        toStageId: applicationStageHistory.toStageId,
        createdAt: applicationStageHistory.createdAt,
      })
      .from(applicationStageHistory)
      .where(
        and(eq(applicationStageHistory.workspaceId, workspaceId), inArray(applicationStageHistory.applicationId, ids)),
      ),
    db
      .select({
        applicationId: offers.applicationId,
        status: offers.status,
        sentAt: offers.sentAt,
        decidedAt: offers.decidedAt,
        expiresAt: offers.expiresAt,
      })
      .from(offers)
      .where(
        and(
          eq(offers.workspaceId, workspaceId),
          inArray(offers.applicationId, ids),
          inArray(offers.status, [...SHOWN_OFFERS]),
        ),
      ),
    db
      .select({
        applicationId: documentRequests.applicationId,
        createdAt: documentRequests.createdAt,
        submittedAt: documentRequests.submittedAt,
        reviewedAt: documentRequests.reviewedAt,
      })
      .from(documentRequests)
      .where(
        and(
          eq(documentRequests.workspaceId, workspaceId),
          inArray(documentRequests.applicationId, ids),
          ne(documentRequests.status, "cancelled"),
        ),
      ),
    db
      .select({
        id: interviews.id,
        applicationId: interviews.applicationId,
        status: interviews.status,
        scheduledAt: interviews.scheduledAt,
        durationMins: interviews.durationMins,
        createdAt: interviews.createdAt,
      })
      .from(interviews)
      .where(and(eq(interviews.workspaceId, workspaceId), inArray(interviews.applicationId, ids))),
    portalMessagesEnabled(workspaceId),
    db
      .select({ showStatus: workspaceSettings.portalShowApplicationStatus })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId))
      .limit(1),
  ]);

  const seen = new Map<string, Date[]>(ids.map((id) => [id, []]));
  const add = (applicationId: string | null, ...dates: Array<Date | null | undefined>) => {
    for (const date of dates) if (applicationId && date) seen.get(applicationId)?.push(date);
  };

  const statusAt = new Map<string, Date>();
  for (const row of rows) {
    const own = stored.find((entry) => entry.id === row.id);
    if (!own) continue;
    // Reactivating a rejection they never heard of is not something they saw.
    const wanted = row.status === "active" ? "application.reactivated" : `application.${row.status}`;
    const logged = latest(
      events.filter((e) => e.applicationId === row.id && e.type === wanted && !e.undone).map((e) => e.createdAt),
    );
    const changed =
      (row.status === "rejected" ? (noticeAt.get(row.id) ?? logged ?? own.rejectedAt) : logged) ?? own.appliedAt;
    statusAt.set(row.id, changed);
    add(row.id, own.appliedAt, changed);
  }

  if (settings?.showStatus !== false) {
    const offered = new Set(offerRows.map((offer) => offer.applicationId));
    const visibleStep = await stepReader(workspaceId, [...new Set(stored.map((row) => row.jobId))]);
    for (const move of history) {
      const own = stored.find((row) => row.id === move.applicationId);
      if (!own || !move.fromStageId) continue;
      const shown = offered.has(own.id);
      const [from, to] = [move.fromStageId, move.toStageId].map((stage) => visibleStep(own.jobId, stage, shown));
      // An ending is told by the status, and a move nobody outside can see by nothing.
      if (from === "ending" || to === "ending" || from === to) continue;
      add(move.applicationId, move.createdAt);
    }
  }

  for (const offer of offerRows) {
    add(offer.applicationId, offer.sentAt, offer.decidedAt, offer.status === "expired" ? offer.expiresAt : null);
  }
  for (const request of requests) {
    add(request.applicationId, request.createdAt, request.submittedAt, request.reviewedAt);
  }

  const logged = (type: string, interviewId: string) =>
    latest(events.filter((e) => e.type === type && e.interviewId === interviewId).map((e) => e.createdAt));
  for (const interview of interviewRows) {
    const ended = new Date(interview.scheduledAt.getTime() + interview.durationMins * 60_000);
    const marked = logged("interview.completed", interview.id);
    add(
      interview.applicationId,
      logged("interview.scheduled", interview.id) ?? interview.createdAt,
      logged("interview.rescheduled", interview.id),
      interview.status === "canceled" ? logged("interview.canceled", interview.id) : null,
      interview.status === "completed" ? (marked && marked < ended ? marked : ended) : null,
    );
  }

  if (messagesOn) await addMessages(workspaceId, stored, add);

  for (const [id, changed] of statusAt) {
    result.set(id, { statusChangedAt: changed, lastUpdateAt: latest(seen.get(id)!)! });
  }
  return result;
}

const latest = (dates: readonly Date[]): Date | null =>
  dates.reduce<Date | null>((max, date) => (!max || date > max ? date : max), null);

/** Which step of their path a stage reads as; "ending" for rejected and withdrawn. */
async function stepReader(workspaceId: string, jobIds: string[]) {
  const stageRows = jobIds.length
    ? await db
        .select()
        .from(jobStages)
        .where(and(eq(jobStages.workspaceId, workspaceId), inArray(jobStages.jobId, jobIds)))
        .orderBy(asc(jobStages.order))
    : [];
  const jobs = new Map(
    jobIds.map((jobId) => {
      const all = stageRows.filter((stage) => stage.jobId === jobId);
      const path: PortalStage[] = all
        .filter((stage) => !OUTCOME_KINDS.has(effectiveStageKind(stage)))
        .map((stage) => ({
          id: stage.id,
          order: stage.order,
          kind: effectiveStageKind(stage),
          publicName: stage.publicName,
        }));
      // The phase keys stand for the labels: only sameness matters here.
      return [jobId, { path, steps: candidateSteps(path, (key) => key) }];
    }),
  );
  return (jobId: string, stageId: string, offerShown: boolean): string | null => {
    const { path, steps } = jobs.get(jobId)!;
    if (!path.some((stage) => stage.id === stageId)) return "ending";
    const visible = candidateVisibleStageId({ stages: path, currentStageId: stageId, status: "active", offerShown });
    return steps.find((step) => visible !== null && step.stageIds.includes(visible))?.id ?? null;
  };
}

/** The portal conversation, without the mail in its threads that is not for them. */
async function addMessages(
  workspaceId: string,
  own: ReadonlyArray<{ id: string; candidateId: string; email: string }>,
  add: (applicationId: string | null, date: Date) => void,
): Promise<void> {
  const mail = await db
    .select({
      applicationId: mailThreads.applicationId,
      candidateId: mailMessages.candidateId,
      direction: mailMessages.direction,
      messageId: mailMessages.messageId,
      fromEmail: mailMessages.fromEmail,
      toEmails: mailMessages.toEmails,
      receivedAt: mailMessages.receivedAt,
    })
    .from(mailMessages)
    .innerJoin(mailThreads, eq(mailThreads.id, mailMessages.threadId))
    .where(
      and(
        eq(mailThreads.workspaceId, workspaceId),
        eq(mailMessages.workspaceId, workspaceId),
        inArray(mailThreads.applicationId, own.map((row) => row.id)),
        isNotNull(mailThreads.portalAt),
      ),
    );
  const addresses = new Map<string, Set<string>>();
  for (const message of mail) {
    const application = own.find((row) => row.id === message.applicationId);
    if (!application || message.candidateId !== application.candidateId) continue;
    let theirs = addresses.get(application.candidateId);
    if (!theirs) {
      theirs = new Set([
        application.email.trim().toLowerCase(),
        ...(await previousEmails(workspaceId, application.candidateId)),
      ]);
      addresses.set(application.candidateId, theirs);
    }
    if (isMailOfCandidate(message, theirs)) add(application.id, message.receivedAt);
  }
}
