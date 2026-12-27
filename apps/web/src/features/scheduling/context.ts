import "server-only";

import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import { applications, candidates, db, jobs, jobStages, member, user } from "@harly/db";

import type { ScheduleApplicationOption, ScheduleMemberOption } from "@/features/candidates/schedule-types";
import { jobInScopeSql } from "@/features/workspaces/actor-access";
import { isUuid } from "@/lib/is-uuid";

import { authorizeScheduling, SchedulingError, type SchedulingContext } from "./access";
import { liveHolds } from "./holds";
import { MAX_PEOPLE } from "./rules";

export type ScheduleContext = {
  candidateId: string;
  candidateName: string;
  candidateEmail: string;
  candidateAvatarUrl: string | null;
  /** The one asked for first, then the person's other active applications in scope. */
  applications: ScheduleApplicationOption[];
  members: ScheduleMemberOption[];
};

/** What the scheduling dialog needs when it is opened away from the profile. */
export async function loadScheduleContext(
  ctx: SchedulingContext,
  applicationId: string,
): Promise<ScheduleContext> {
  const actor = await authorizeScheduling(ctx);
  const inScope = and(
    eq(applications.workspaceId, ctx.workspaceId),
    jobInScopeSql(actor, applications.jobId),
  );
  const [asked] = isUuid(applicationId)
    ? await db
        .select({
          candidateId: candidates.id,
          firstName: candidates.firstName,
          lastName: candidates.lastName,
          email: candidates.email,
          avatarUrl: candidates.avatarUrl,
        })
        .from(applications)
        .innerJoin(candidates, and(eq(candidates.id, applications.candidateId), isNull(candidates.deletedAt)))
        .where(and(inScope, eq(applications.id, applicationId)))
    : [];
  if (!asked) throw new SchedulingError("not_found");
  const [own, members] = await Promise.all([
    db
      .select({
        applicationId: applications.id,
        jobTitle: jobs.title,
        currentStageName: jobStages.name,
        status: applications.status,
      })
      .from(applications)
      .innerJoin(jobs, eq(jobs.id, applications.jobId))
      .leftJoin(jobStages, eq(jobStages.id, applications.currentStageId))
      .where(and(inScope, eq(applications.candidateId, asked.candidateId)))
      .orderBy(asc(applications.createdAt)),
    db
      .select({ userId: member.userId, name: user.name, image: user.image })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, ctx.workspaceId), eq(member.status, "active")))
      .orderBy(asc(user.name)),
  ]);
  return {
    candidateId: asked.candidateId,
    candidateName: `${asked.firstName} ${asked.lastName}`.trim(),
    candidateEmail: asked.email,
    candidateAvatarUrl: asked.avatarUrl,
    applications: own.sort((a, b) =>
      Number(b.applicationId === applicationId) - Number(a.applicationId === applicationId),
    ),
    members,
  };
}

/**
 * Who of these has the time reserved by an invitation. Scheduling by hand is
 * not refused for it: the person scheduling is told.
 */
export async function heldPeople(
  ctx: SchedulingContext,
  input: { userIds: string[]; startsAt: Date; durationMins: number },
): Promise<string[]> {
  await authorizeScheduling(ctx);
  const userIds = [...new Set(input.userIds)].slice(0, MAX_PEOPLE);
  if (Number.isNaN(input.startsAt.getTime())) return [];
  const holds = await liveHolds({
    workspaceId: ctx.workspaceId,
    userIds,
    from: input.startsAt,
    to: new Date(input.startsAt.getTime() + input.durationMins * 60_000),
  });
  if (holds.length === 0) return [];
  const rows = await db
    .select({ name: user.name })
    .from(user)
    .where(inArray(user.id, [...new Set(holds.map((hold) => hold.userId))]))
    .orderBy(asc(user.name));
  return rows.map((row) => row.name);
}
