import "server-only";

import {
  and,
  asc,
  between,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNull,
  or,
  type SQL,
} from "drizzle-orm";

import { db } from "@harly/db";
import {
  candidates,
  interviewFeedbackRequests,
  interviewParticipants,
  interviewSyncs,
  interviews,
  jobs,
  scorecards,
  user as authUsers,
} from "@harly/db";
import { jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";
import { resolveSearchActor } from "@/features/search/workspace-search";
import type {
  CandidateInterviewItem,
  InterviewFeedbackItem,
  InterviewParticipantItem,
  UpcomingInterviewItem,
} from "@/features/interviews/shared";
import type { InterviewBrief } from "@/lib/ai/schemas";

/**
 * Which interviews a list returns. `mine` keeps the ones the viewer leads or
 * sits on as a panelist: interviewers default to it, coordinators and
 * recruiters see the whole workspace.
 */
export type InterviewAudience = "all" | "mine";

/** The viewer is the lead or a panelist of the interview. */
export function interviewIsMineSql(userId: string): SQL {
  return or(
    eq(interviews.interviewerId, userId),
    exists(
      db
        .select({ id: interviewParticipants.id })
        .from(interviewParticipants)
        .where(
          and(
            eq(interviewParticipants.interviewId, interviews.id),
            eq(interviewParticipants.userId, userId),
          ),
        ),
    ),
  )!;
}

const baseSelect = {
  id: interviews.id,
  applicationId: interviews.applicationId,
  type: interviews.type,
  mode: interviews.mode,
  status: interviews.status,
  scheduledAt: interviews.scheduledAt,
  durationMins: interviews.durationMins,
  title: interviews.title,
  location: interviews.location,
  notes: interviews.notes,
  candidateMessage: interviews.candidateMessage,
  interviewerId: interviews.interviewerId,
  interviewerName: authUsers.name,
  interviewerImage: authUsers.image,
  jobId: jobs.id,
  jobTitle: jobs.title,
  candidateId: candidates.id,
  first: candidates.firstName,
  last: candidates.lastName,
  gcalEventId: interviews.gcalEventId,
  outlookEventId: interviews.outlookEventId,
  meetLink: interviews.meetLink,
  teamsMeetingId: interviews.teamsMeetingId,
  zoomMeetingId: interviews.zoomMeetingId,
  candidateConfirmedAt: interviews.candidateConfirmedAt,
  rescheduleRequestedAt: interviews.rescheduleRequestedAt,
};

type Row = {
  [K in keyof typeof baseSelect]: (typeof baseSelect)[K]["_"]["data"];
};

async function selectRows(
  actor: WorkspaceSearchActor,
  where: (SQL | undefined)[],
  order: "asc" | "desc",
): Promise<Row[]> {
  return db
    .select(baseSelect)
    .from(interviews)
    .innerJoin(
      candidates,
      and(
        eq(candidates.workspaceId, actor.workspaceId),
        eq(candidates.id, interviews.candidateId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.workspaceId, actor.workspaceId),
        eq(jobs.id, interviews.jobId),
        isNull(jobs.deletedAt),
        jobScopeSql(actor),
      ),
    )
    .leftJoin(authUsers, eq(authUsers.id, interviews.interviewerId))
    .where(and(eq(interviews.workspaceId, actor.workspaceId), ...where))
    .orderBy(
      order === "asc"
        ? asc(interviews.scheduledAt)
        : desc(interviews.scheduledAt),
      asc(interviews.createdAt),
      asc(interviews.id),
    ) as unknown as Promise<Row[]>;
}

async function loadParticipants(
  workspaceId: string,
  rows: readonly Row[],
): Promise<Map<string, InterviewParticipantItem[]>> {
  const byInterview = new Map<string, InterviewParticipantItem[]>();
  if (rows.length === 0) return byInterview;
  const panel = await db
    .select({
      interviewId: interviewParticipants.interviewId,
      userId: interviewParticipants.userId,
      role: interviewParticipants.role,
      name: authUsers.name,
      image: authUsers.image,
    })
    .from(interviewParticipants)
    .innerJoin(authUsers, eq(authUsers.id, interviewParticipants.userId))
    .where(
      and(
        eq(interviewParticipants.workspaceId, workspaceId),
        inArray(
          interviewParticipants.interviewId,
          rows.map((row) => row.id),
        ),
      ),
    )
    .orderBy(asc(interviewParticipants.createdAt));
  for (const person of panel) {
    const list = byInterview.get(person.interviewId) ?? [];
    list.push({
      userId: person.userId,
      name: person.name,
      image: person.image,
      role:
        person.role === "lead" || person.role === "observer"
          ? person.role
          : "interviewer",
    });
    byInterview.set(person.interviewId, list);
  }
  // The lead is always first, and present even on rows written before panels.
  for (const row of rows) {
    const list = byInterview.get(row.id) ?? [];
    const withoutLead = list.filter((p) => p.userId !== row.interviewerId);
    byInterview.set(
      row.id,
      row.interviewerId
        ? [
            {
              userId: row.interviewerId,
              name: row.interviewerName,
              image: row.interviewerImage,
              role: "lead",
            },
            ...withoutLead,
          ]
        : withoutLead,
    );
  }
  return byInterview;
}

function toItem(
  row: Row,
  participants: InterviewParticipantItem[],
): UpcomingInterviewItem {
  return {
    id: row.id,
    applicationId: row.applicationId,
    type: row.type,
    mode: row.mode,
    status: row.status,
    scheduledAt: row.scheduledAt.toISOString(),
    durationMins: row.durationMins,
    title: row.title,
    location: row.location,
    notes: row.notes,
    candidateMessage: row.candidateMessage,
    interviewerId: row.interviewerId,
    interviewerName: row.interviewerName,
    interviewerImage: row.interviewerImage,
    participants,
    jobId: row.jobId,
    jobTitle: row.jobTitle,
    candidateId: row.candidateId,
    candidateName: `${row.first} ${row.last}`,
    gcalEventId: row.gcalEventId,
    outlookEventId: row.outlookEventId,
    meetLink: row.meetLink,
    teamsMeetingId: row.teamsMeetingId,
    zoomMeetingId: row.zoomMeetingId,
    candidateConfirmedAt: row.candidateConfirmedAt?.toISOString() ?? null,
    rescheduleRequestedAt: row.rescheduleRequestedAt?.toISOString() ?? null,
    endedUnclosed:
      row.status === "scheduled" &&
      row.scheduledAt.getTime() + row.durationMins * 60_000 < Date.now(),
  };
}

async function toItems(
  actor: WorkspaceSearchActor,
  rows: Row[],
): Promise<UpcomingInterviewItem[]> {
  const participants = await loadParticipants(actor.workspaceId, rows);
  return rows.map((row) => toItem(row, participants.get(row.id) ?? []));
}

/** All interviews for a candidate, newest scheduled first. */
export async function listCandidateInterviews(
  candidateId: string,
): Promise<CandidateInterviewItem[]> {
  const actor = await resolveSearchActor();
  const rows = await selectRows(
    actor,
    [eq(interviews.candidateId, candidateId)],
    "desc",
  );
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);

  const [syncRows, briefRows, feedbackRows, mineRows, items] = await Promise.all([
    db
      .select({
        id: interviewSyncs.id,
        interviewId: interviewSyncs.interviewId,
        provider: interviewSyncs.provider,
        operation: interviewSyncs.operation,
        status: interviewSyncs.status,
        attempts: interviewSyncs.attempts,
        lastError: interviewSyncs.lastError,
        nextRetryAt: interviewSyncs.nextRetryAt,
      })
      .from(interviewSyncs)
      .where(
        and(
          eq(interviewSyncs.workspaceId, actor.workspaceId),
          inArray(interviewSyncs.interviewId, ids),
        ),
      ),
    db
      .select({ id: interviews.id, briefContent: interviews.briefContent })
      .from(interviews)
      .where(
        and(
          eq(interviews.workspaceId, actor.workspaceId),
          inArray(interviews.id, ids),
        ),
      ),
    db
      .select({
        interviewId: interviewFeedbackRequests.interviewId,
        userId: interviewFeedbackRequests.userId,
        status: interviewFeedbackRequests.status,
        dueAt: interviewFeedbackRequests.dueAt,
        name: authUsers.name,
      })
      .from(interviewFeedbackRequests)
      .innerJoin(authUsers, eq(authUsers.id, interviewFeedbackRequests.userId))
      .where(
        and(
          eq(interviewFeedbackRequests.workspaceId, actor.workspaceId),
          inArray(interviewFeedbackRequests.interviewId, ids),
        ),
      ),
    db
      .select({
        interviewId: scorecards.interviewId,
        rating: scorecards.rating,
        comment: scorecards.comment,
      })
      .from(scorecards)
      .where(
        and(
          eq(scorecards.workspaceId, actor.workspaceId),
          eq(scorecards.authorId, actor.userId),
          inArray(scorecards.interviewId, ids),
        ),
      ),
    toItems(actor, rows),
  ]);

  const syncsByInterview = new Map<string, typeof syncRows>();
  for (const sync of syncRows) {
    const current = syncsByInterview.get(sync.interviewId) ?? [];
    current.push(sync);
    syncsByInterview.set(sync.interviewId, current);
  }
  const briefs = new Map(briefRows.map((row) => [row.id, row.briefContent]));
  const feedbackByInterview = new Map<string, InterviewFeedbackItem[]>();
  for (const request of feedbackRows) {
    if (!request.interviewId) continue;
    const current = feedbackByInterview.get(request.interviewId) ?? [];
    current.push({
      userId: request.userId,
      name: request.name,
      status: request.status,
      dueAt: request.dueAt.toISOString(),
    });
    feedbackByInterview.set(request.interviewId, current);
  }
  const mine = new Map(
    mineRows.map((row) => [
      row.interviewId,
      { rating: row.rating, comment: row.comment },
    ]),
  );

  return items.map((item) => ({
    ...item,
    syncs: (syncsByInterview.get(item.id) ?? []).map((sync) => ({
      id: sync.id,
      provider: sync.provider,
      operation: sync.operation,
      status: sync.status,
      attempts: sync.attempts,
      lastError: sync.lastError,
      nextRetryAt: sync.nextRetryAt?.toISOString() ?? null,
    })),
    briefContent: (briefs.get(item.id) ?? null) as InterviewBrief | null,
    feedback: feedbackByInterview.get(item.id) ?? [],
    myFeedback: mine.get(item.id) ?? null,
  }));
}

/** Upcoming scheduled interviews across the workspace, soonest first. */
export async function listUpcomingInterviews(
  audience: InterviewAudience = "all",
  options: { jobId?: string } = {},
): Promise<UpcomingInterviewItem[]> {
  const actor = await resolveSearchActor();
  const rows = await selectRows(
    actor,
    [
      eq(interviews.status, "scheduled"),
      gte(interviews.scheduledAt, new Date()),
      options.jobId ? eq(interviews.jobId, options.jobId) : undefined,
      audience === "mine" ? interviewIsMineSql(actor.userId) : undefined,
    ],
    "asc",
  );
  return toItems(actor, rows);
}

/** All interviews scheduled within [start, end], any status , powers the calendar grid. */
export async function listInterviewsForRange(
  start: Date,
  end: Date,
  audience: InterviewAudience = "all",
): Promise<UpcomingInterviewItem[]> {
  const actor = await resolveSearchActor();
  const rows = await selectRows(
    actor,
    [
      between(interviews.scheduledAt, start, end),
      audience === "mine" ? interviewIsMineSql(actor.userId) : undefined,
    ],
    "asc",
  );
  return toItems(actor, rows);
}
