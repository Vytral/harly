import "server-only";

import { and, desc, eq, exists, inArray, isNull, lt, or } from "drizzle-orm";

import { ApiError, type Cursor } from "@harly/api";
import {
  candidates,
  db,
  interviewParticipants,
  interviews,
  jobs,
  type Interview,
} from "@harly/db";

import { interviewIsMineSql } from "./data";
import { asApiError } from "./errors";
import { retryInterviewSyncsForInterview } from "./sync-retry";
import {
  closeInterview,
  createInterview,
  updateInterview,
} from "./lifecycle";
import type { MeetingProvider } from "./delivery";
import { serializeInterview } from "./serialize";
import { InterviewProviderReconciliationError } from "@/lib/interviews/sync-ledger";
import { jobInScopeSql, type ActorAccess } from "@/features/workspaces/actor-access";

export { serializeInterview };

/**
 * Workspace-scoped, session-free interview service for REST API handlers and
 * workflow actions. It is a thin adapter over `./lifecycle`, which owns the
 * behavior; what lives here is API-shaped input, reads and error mapping.
 */

export const INTERVIEW_TYPES = [
  "screening",
  "culture_fit",
  "technical",
  "onsite",
  "final",
] as const;

export const INTERVIEW_MODES = ["video", "phone", "onsite"] as const;
export const INTERVIEW_STATUSES = [
  "scheduled",
  "completed",
  "canceled",
  "no_show",
] as const;

export type ApiMeetingProvider = MeetingProvider;

export type InterviewApiInput = {
  applicationId: string;
  candidateId: string;
  interviewerId?: string | null;
  panelIds?: string[];
  title?: string | null;
  type: (typeof INTERVIEW_TYPES)[number];
  mode: (typeof INTERVIEW_MODES)[number];
  scheduledAt: Date;
  durationMins: number;
  location?: string | null;
  /** Internal notes. Never sent to the candidate. */
  notes?: string | null;
  /** Shown to the candidate in the invitation. */
  candidateMessage?: string | null;
  meetingProvider?: ApiMeetingProvider;
  /** Default true. */
  notifyCandidate?: boolean;
};

export type InterviewApiUpdate = Partial<
  Omit<InterviewApiInput, "applicationId" | "candidateId">
>;

/** Serialized rows with their panel, in one query for a list. */
export async function presentInterviews(
  workspaceId: string,
  rows: readonly Interview[],
) {
  const panel = new Map<string, string[]>();
  if (rows.length > 0) {
    const people = await db
      .select({
        interviewId: interviewParticipants.interviewId,
        userId: interviewParticipants.userId,
        role: interviewParticipants.role,
      })
      .from(interviewParticipants)
      .where(
        and(
          eq(interviewParticipants.workspaceId, workspaceId),
          inArray(
            interviewParticipants.interviewId,
            rows.map((row) => row.id),
          ),
        ),
      );
    for (const person of people) {
      if (person.role === "lead") continue;
      const list = panel.get(person.interviewId) ?? [];
      list.push(person.userId);
      panel.set(person.interviewId, list);
    }
  }
  return rows.map((row) => serializeInterview(row, panel.get(row.id) ?? []));
}

export async function presentInterview(workspaceId: string, row: Interview) {
  return (await presentInterviews(workspaceId, [row]))[0]!;
}

function cursorWhere(cursor: Cursor | null) {
  if (!cursor) return undefined;
  const createdAt = new Date(cursor.createdAt);
  return or(
    lt(interviews.createdAt, createdAt),
    and(eq(interviews.createdAt, createdAt), lt(interviews.id, cursor.id)),
  );
}

export async function listInterviewsForApi(input: {
  workspaceId: string;
  /** The member the key acts as; records outside their role scope are left out. */
  viewer: ActorAccess;
  candidateId?: string;
  applicationId?: string;
  jobId?: string;
  interviewerId?: string;
  status?: Interview["status"];
  cursor: Cursor | null;
  limit: number;
}): Promise<Interview[]> {
  return db
    .select()
    .from(interviews)
    .where(
      and(
        eq(interviews.workspaceId, input.workspaceId),
        jobInScopeSql(input.viewer, interviews.jobId),
        input.candidateId ? eq(interviews.candidateId, input.candidateId) : undefined,
        input.applicationId
          ? eq(interviews.applicationId, input.applicationId)
          : undefined,
        input.jobId ? eq(interviews.jobId, input.jobId) : undefined,
        // The lead or a panelist.
        input.interviewerId ? interviewIsMineSql(input.interviewerId) : undefined,
        input.status ? eq(interviews.status, input.status) : undefined,
        cursorWhere(input.cursor),
      ),
    )
    .orderBy(desc(interviews.createdAt), desc(interviews.id))
    .limit(input.limit + 1);
}

export async function getInterviewForApi(input: {
  workspaceId: string;
  interviewId: string;
  database?: typeof db;
}): Promise<Interview> {
  const database = input.database ?? db;
  const [interview] = await database
    .select()
    .from(interviews)
    .where(
      and(
        eq(interviews.workspaceId, input.workspaceId),
        eq(interviews.id, input.interviewId),
        exists(
          database
            .select({ id: candidates.id })
            .from(candidates)
            .where(
              and(
                eq(candidates.id, interviews.candidateId),
                eq(candidates.workspaceId, input.workspaceId),
                isNull(candidates.deletedAt),
              ),
            ),
        ),
        exists(
          database
            .select({ id: jobs.id })
            .from(jobs)
            .where(
              and(
                eq(jobs.id, interviews.jobId),
                eq(jobs.workspaceId, input.workspaceId),
                isNull(jobs.deletedAt),
              ),
            ),
        ),
      ),
    )
    .limit(1);
  if (!interview) throw ApiError.notFound("Interview not found.");
  return interview;
}


async function reconcile(
  input: { workspaceId: string; strictSideEffects?: boolean; database?: typeof db },
  interview: Interview,
) {
  const reconciliation = await retryInterviewSyncsForInterview({
    workspaceId: input.workspaceId,
    interviewId: interview.id,
    database: input.database,
  });
  if (input.strictSideEffects && reconciliation.failed > 0) {
    throw new InterviewProviderReconciliationError();
  }
}

export async function createInterviewForApi(input: {
  workspaceId: string;
  actorUserId: string;
  values: InterviewApiInput;
  workflowEffectId?: string;
  strictSideEffects?: boolean;
  meetingProvider?: ApiMeetingProvider;
  database?: typeof db;
}): Promise<Interview> {
  const { values } = input;
  const result = await asApiError(() =>
    createInterview(
      {
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        via: input.workflowEffectId ? "workflow" : "api",
        strict: input.strictSideEffects,
        database: input.database,
      },
      values,
      {
        source: input.workflowEffectId ? "workflow" : "api",
        workflowEffectId: input.workflowEffectId,
        meetingProvider: input.meetingProvider ?? values.meetingProvider,
        notifyCandidate: values.notifyCandidate,
      },
    ),
  );
  // A workflow retry that found the interview already created only has to
  // finish any provider work the first attempt left behind.
  if (!result.applied) await reconcile(input, result.interview);
  return result.interview;
}

export async function updateInterviewForApi(input: {
  workspaceId: string;
  actorUserId: string;
  interviewId: string;
  values: InterviewApiUpdate;
  workflowEffectId?: string;
  strictSideEffects?: boolean;
  database?: typeof db;
}): Promise<Interview> {
  const { values } = input;
  const result = await asApiError(() =>
    updateInterview(
      {
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        via: input.workflowEffectId ? "workflow" : "api",
        strict: input.strictSideEffects,
        database: input.database,
      },
      input.interviewId,
      values,
      {
        workflowEffectId: input.workflowEffectId,
        meetingProvider: values.meetingProvider,
        notifyCandidate: values.notifyCandidate,
      },
    ),
  );
  if (input.workflowEffectId && !result.applied) await reconcile(input, result.interview);
  return result.interview;
}

export async function setInterviewStatusForApi(input: {
  workspaceId: string;
  actorUserId: string;
  interviewId: string;
  status: "completed" | "canceled" | "no_show";
  workflowEffectId?: string;
  strictSideEffects?: boolean;
  database?: typeof db;
}): Promise<Interview> {
  const result = await asApiError(() =>
    closeInterview(
      {
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        via: input.workflowEffectId ? "workflow" : "api",
        strict: input.strictSideEffects,
        database: input.database,
      },
      input.interviewId,
      input.status,
      { workflowEffectId: input.workflowEffectId },
    ),
  );
  if (input.workflowEffectId && !result.applied) await reconcile(input, result.interview);
  return result.interview;
}
