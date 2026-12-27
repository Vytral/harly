import "server-only";

import { and, eq, inArray } from "drizzle-orm";

import { jobs, jobStages, workspaceSettings, type db } from "@harly/db";

import type { EmailMode, NotificationCategory } from "./kinds";
import type { StageEmailSetting } from "./policy";

/**
 * The only place comms reads rules and preferences. The team's preferences are
 * not read yet, so every member reads as 0.6.4.
 */

export type CategoryPreference = { inApp?: boolean; email?: EmailMode };
export type CategoryPreferences = Partial<Record<NotificationCategory, CategoryPreference>>;

export type CommsSettings = {
  /** `null`: never chosen, so it depends on the surface. */
  stageEmailPolicy: StageEmailSetting | null;
  /** Grace period before a stage email in `automatic` mode. */
  stageEmailDelayMinutes: number;
  candidateSenderMode: "member" | "workspace";
  /** Hold on a rejection made in a review session; 0 sends at once. */
  reviewRejectionHoldMinutes: number;
  /** Overrides of the workspace rule, by destination stage id. */
  stageModes: Map<string, { stage: StageEmailSetting | null; job: StageEmailSetting | null }>;
  teamDefaults: CategoryPreferences;
  /** By user id; a member's choice wins over the team default. */
  preferences: Map<string, CategoryPreferences>;
};

type Read = (
  input: { workspaceId: string; stageIds: readonly string[]; userIds: readonly string[] },
  database: typeof db,
) => Promise<CommsSettings>;

export const readCommsSettings: Read = async ({ workspaceId, stageIds }, database) => {
  const [workspace] = await database
    .select({
      stageEmailPolicy: workspaceSettings.stageEmailPolicy,
      stageEmailDelayMinutes: workspaceSettings.stageEmailDelayMinutes,
      candidateSenderMode: workspaceSettings.candidateSenderMode,
      reviewRejectionHoldMinutes: workspaceSettings.reviewRejectionHoldMinutes,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  const stages = stageIds.length
    ? await database
        .select({ id: jobStages.id, stage: jobStages.emailMode, job: jobs.stageEmailMode })
        .from(jobStages)
        .innerJoin(jobs, and(eq(jobs.id, jobStages.jobId), eq(jobs.workspaceId, workspaceId)))
        .where(and(eq(jobStages.workspaceId, workspaceId), inArray(jobStages.id, [...stageIds])))
    : [];
  return {
    stageEmailPolicy: workspace?.stageEmailPolicy ?? null,
    stageEmailDelayMinutes: workspace?.stageEmailDelayMinutes ?? 2,
    candidateSenderMode: workspace?.candidateSenderMode ?? "member",
    reviewRejectionHoldMinutes: workspace?.reviewRejectionHoldMinutes ?? 10,
    stageModes: new Map(stages.map(({ id, stage, job }) => [id, { stage, job }])),
    teamDefaults: {},
    preferences: new Map(),
  };
};
