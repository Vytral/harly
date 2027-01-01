import "server-only";

import { and, eq, inArray, or } from "drizzle-orm";

import {
  jobs,
  jobStages,
  notificationPreferences,
  subscriptions,
  workspaceSettings,
  type db,
} from "@harly/db";

import type { EmailMode, NotificationCategory } from "./kinds";
import type { StageEmailSetting } from "./policy";

/**
 * The only place comms reads rules and preferences. Unset values read as 0.6.4.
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
  /** By user id: what they follow or mute among the records asked about. */
  subscriptions: Map<string, Subscribed>;
};

export type SubscriptionState = "following" | "muted";
export type Subscribed = {
  jobs: Map<string, SubscriptionState>;
  candidates: Map<string, SubscriptionState>;
};

type Read = (
  input: {
    workspaceId: string;
    stageIds: readonly string[];
    userIds: readonly string[];
    candidateIds: readonly string[];
    jobIds: readonly string[];
  },
  database: typeof db,
) => Promise<CommsSettings>;

export const readCommsSettings: Read = async (input, database) => {
  const { workspaceId, stageIds } = input;
  const [workspace] = await database
    .select({
      stageEmailPolicy: workspaceSettings.stageEmailPolicy,
      stageEmailDelayMinutes: workspaceSettings.stageEmailDelayMinutes,
      candidateSenderMode: workspaceSettings.candidateSenderMode,
      reviewRejectionHoldMinutes: workspaceSettings.reviewRejectionHoldMinutes,
      teamDefaults: workspaceSettings.teamNotificationDefaults,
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
  const settings: CommsSettings = {
    stageEmailPolicy: workspace?.stageEmailPolicy ?? null,
    stageEmailDelayMinutes: workspace?.stageEmailDelayMinutes ?? 2,
    candidateSenderMode: workspace?.candidateSenderMode ?? "member",
    reviewRejectionHoldMinutes: workspace?.reviewRejectionHoldMinutes ?? 10,
    stageModes: new Map(stages.map(({ id, stage, job }) => [id, { stage, job }])),
    teamDefaults: (workspace?.teamDefaults ?? {}) as CategoryPreferences,
    preferences: new Map(),
    subscriptions: new Map(),
  };
  if (input.userIds.length === 0) return settings;

  const stored = await database
    .select({
      userId: notificationPreferences.userId,
      categories: notificationPreferences.categories,
    })
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.workspaceId, workspaceId),
        inArray(notificationPreferences.userId, [...input.userIds]),
      ),
    );
  settings.preferences = new Map(
    stored.map((row) => [row.userId, row.categories as CategoryPreferences]),
  );

  const targets = [
    input.jobIds.length ? inArray(subscriptions.jobId, [...input.jobIds]) : undefined,
    input.candidateIds.length
      ? inArray(subscriptions.candidateId, [...input.candidateIds])
      : undefined,
  ].filter((target) => target !== undefined);
  if (targets.length === 0) return settings;
  const rows = await database
    .select({
      userId: subscriptions.userId,
      jobId: subscriptions.jobId,
      candidateId: subscriptions.candidateId,
      state: subscriptions.state,
    })
    .from(subscriptions)
    .where(and(eq(subscriptions.workspaceId, workspaceId), or(...targets)));
  for (const row of rows) {
    const of = settings.subscriptions.get(row.userId) ?? {
      jobs: new Map(),
      candidates: new Map(),
    };
    if (row.jobId) of.jobs.set(row.jobId, row.state);
    if (row.candidateId) of.candidates.set(row.candidateId, row.state);
    settings.subscriptions.set(row.userId, of);
  }
  return settings;
};
