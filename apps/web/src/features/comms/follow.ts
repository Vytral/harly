import "server-only";

import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";

import { ApiError } from "@harly/api";
import { applications, candidates, db, jobHiringTeam, jobs, subscriptions } from "@harly/db";

import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  requireCandidatePermission,
  requireJobPermission,
} from "@/features/workspaces/permissions-server";

import type { SubscriptionState } from "./settings";

const targetSchema = z.union([
  z.strictObject({ jobId: z.uuid() }),
  z.strictObject({ candidateId: z.uuid() }),
]);

export type FollowTarget = z.infer<typeof targetSchema>;

export type FollowState = {
  state: SubscriptionState | null;
  /** Why notices reach them with no choice made. */
  because: "owner" | "team" | null;
  /** On a candidate with no choice of its own: what they said about a job of theirs. */
  fromJob: SubscriptionState | null;
};

/** The signed-in member's choice for a record they can open. */
export async function getFollowState(input: FollowTarget): Promise<FollowState> {
  const parsed = targetSchema.safeParse(input);
  if (!parsed.success) throw ApiError.unprocessable("Choose one job or one candidate.");
  const target = parsed.data;
  const { organization, user } = await getWorkspaceContext();
  const mine = and(
    eq(subscriptions.workspaceId, organization.id),
    eq(subscriptions.userId, user.id),
  );

  let jobIds: string[];
  let owns = false;
  if ("jobId" in target) {
    await requireJobPermission("jobs:view", target.jobId);
    jobIds = [target.jobId];
  } else {
    const [candidate] = await db
      .select({ id: candidates.id })
      .from(candidates)
      .where(
        and(eq(candidates.id, target.candidateId), eq(candidates.workspaceId, organization.id)),
      )
      .limit(1);
    if (!candidate) throw ApiError.notFound("Candidate not found.");
    await requireCandidatePermission("candidates:view", target.candidateId);
    const rows = await db
      .select({ jobId: applications.jobId, ownerId: applications.ownerId })
      .from(applications)
      .innerJoin(jobs, and(eq(jobs.id, applications.jobId), isNull(jobs.deletedAt)))
      .where(
        and(
          eq(applications.workspaceId, organization.id),
          eq(applications.candidateId, target.candidateId),
        ),
      );
    jobIds = rows.map((row) => row.jobId);
    owns = rows.some((row) => row.ownerId === user.id);
  }

  const column = "jobId" in target ? subscriptions.jobId : subscriptions.candidateId;
  const [own] = await db
    .select({ state: subscriptions.state })
    .from(subscriptions)
    .where(and(mine, eq(column, "jobId" in target ? target.jobId : target.candidateId)))
    .limit(1);
  const onTeam = jobIds.length
    ? await db
        .select({ jobId: jobHiringTeam.jobId })
        .from(jobHiringTeam)
        .where(
          and(
            eq(jobHiringTeam.workspaceId, organization.id),
            eq(jobHiringTeam.userId, user.id),
            inArray(jobHiringTeam.jobId, jobIds),
          ),
        )
        .limit(1)
    : [];
  const overJobs =
    !own && "candidateId" in target && jobIds.length
      ? await db
          .select({ state: subscriptions.state })
          .from(subscriptions)
          .where(and(mine, inArray(subscriptions.jobId, jobIds)))
      : [];
  return {
    state: own?.state ?? null,
    because: owns ? "owner" : onTeam.length ? "team" : null,
    fromJob: overJobs.find((row) => row.state === "muted")?.state ?? overJobs[0]?.state ?? null,
  };
}
