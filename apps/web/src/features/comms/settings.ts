import "server-only";

import type { db } from "@harly/db";

import type { EmailMode, NotificationCategory } from "./kinds";
import type { StageEmailSetting } from "./policy";

/**
 * The only place comms reads rules and preferences. Their columns and tables do
 * not exist yet, so every workspace reads as 0.6.4; the packages that add them
 * change this file and nothing else.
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

export const readCommsSettings: Read = async () => ({
  stageEmailPolicy: null,
  stageEmailDelayMinutes: 2,
  candidateSenderMode: "member",
  reviewRejectionHoldMinutes: 10,
  stageModes: new Map(),
  teamDefaults: {},
  preferences: new Map(),
});
