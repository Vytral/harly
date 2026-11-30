import "server-only";

import { and, asc, eq, inArray, notInArray } from "drizzle-orm";

import {
  db,
  interviewParticipants,
  interviews,
  user as authUsers,
} from "@harly/db";

import type { InterviewParticipantRole } from "./shared";

type Executor = Pick<typeof db, "select" | "insert" | "delete" | "update">;

export type InterviewPerson = {
  userId: string;
  name: string | null;
  email: string | null;
  role: InterviewParticipantRole;
};

/**
 * Everyone on an interview: the lead (`interviews.interviewerId`, kept for
 * backward compatibility) first, then the panel. A lead without a participant
 * row (older interviews) is still returned.
 */
export async function loadInterviewPeople(input: {
  workspaceId: string;
  interviewId: string;
  database?: Executor;
}): Promise<InterviewPerson[]> {
  const database = input.database ?? db;
  const [interview] = await database
    .select({ interviewerId: interviews.interviewerId })
    .from(interviews)
    .where(
      and(
        eq(interviews.workspaceId, input.workspaceId),
        eq(interviews.id, input.interviewId),
      ),
    )
    .limit(1);
  if (!interview) return [];

  const rows = await database
    .select({
      userId: interviewParticipants.userId,
      role: interviewParticipants.role,
      name: authUsers.name,
      email: authUsers.email,
    })
    .from(interviewParticipants)
    .innerJoin(authUsers, eq(authUsers.id, interviewParticipants.userId))
    .where(
      and(
        eq(interviewParticipants.workspaceId, input.workspaceId),
        eq(interviewParticipants.interviewId, input.interviewId),
      ),
    )
    .orderBy(asc(interviewParticipants.createdAt));

  const people = new Map<string, InterviewPerson>();
  if (interview.interviewerId) {
    const [lead] = await database
      .select({ name: authUsers.name, email: authUsers.email })
      .from(authUsers)
      .where(eq(authUsers.id, interview.interviewerId))
      .limit(1);
    people.set(interview.interviewerId, {
      userId: interview.interviewerId,
      name: lead?.name ?? null,
      email: lead?.email ?? null,
      role: "lead",
    });
  }
  for (const row of rows) {
    if (people.has(row.userId)) continue;
    people.set(row.userId, {
      userId: row.userId,
      name: row.name,
      email: row.email,
      role: row.role === "observer" ? "observer" : "interviewer",
    });
  }
  return [...people.values()];
}

/** Calendar attendees: the candidate plus every person on the interview. */
export async function loadInterviewAttendeeEmails(input: {
  workspaceId: string;
  interviewId: string;
  candidateEmail?: string | null;
  database?: Executor;
}): Promise<string[]> {
  const people = await loadInterviewPeople(input);
  const emails = [input.candidateEmail, ...people.map((p) => p.email)].filter(
    (email): email is string => Boolean(email),
  );
  return [...new Set(emails)];
}

/** Ids of the people who owe feedback: the lead and panelists, not observers. */
export function interviewersOwingFeedback(people: readonly InterviewPerson[]): string[] {
  return people.filter((p) => p.role !== "observer").map((p) => p.userId);
}

/**
 * Make the participant rows match the requested people. `leadId` also lives on
 * `interviews.interviewerId`; it is mirrored here as role `lead` so every
 * "mine" query can use one table. Pass the full desired panel each time.
 */
export async function replaceInterviewParticipants(
  tx: Executor,
  input: {
    workspaceId: string;
    interviewId: string;
    leadId: string | null;
    panelIds: readonly string[];
    observerIds?: readonly string[];
  },
): Promise<void> {
  const wanted = new Map<string, InterviewParticipantRole>();
  for (const id of input.observerIds ?? []) wanted.set(id, "observer");
  for (const id of input.panelIds) wanted.set(id, "interviewer");
  if (input.leadId) wanted.set(input.leadId, "lead");

  const ids = [...wanted.keys()];
  if (ids.length === 0) {
    await tx
      .delete(interviewParticipants)
      .where(eq(interviewParticipants.interviewId, input.interviewId));
    return;
  }
  await tx
    .delete(interviewParticipants)
    .where(
      and(
        eq(interviewParticipants.interviewId, input.interviewId),
        notInArray(interviewParticipants.userId, ids),
      ),
    );
  for (const [userId, role] of wanted) {
    await tx
      .insert(interviewParticipants)
      .values({
        workspaceId: input.workspaceId,
        interviewId: input.interviewId,
        userId,
        role,
      })
      .onConflictDoUpdate({
        target: [interviewParticipants.interviewId, interviewParticipants.userId],
        set: { role },
      });
  }
}

/** Interview ids on which the user is lead or panelist (`mine`). */
export async function interviewIdsForUser(
  workspaceId: string,
  userId: string,
  candidateInterviewIds: readonly string[],
  database: Executor = db,
): Promise<Set<string>> {
  if (candidateInterviewIds.length === 0) return new Set();
  const rows = await database
    .select({ id: interviewParticipants.interviewId })
    .from(interviewParticipants)
    .where(
      and(
        eq(interviewParticipants.workspaceId, workspaceId),
        eq(interviewParticipants.userId, userId),
        inArray(interviewParticipants.interviewId, [...candidateInterviewIds]),
      ),
    );
  return new Set(rows.map((row) => row.id));
}
