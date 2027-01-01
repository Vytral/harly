import { jobStageUpdateSchema } from "@harly/validators";

import type { StageSettingDef } from "./types";

export type StageEmailConfig = { candidateUpdatesEnabled: boolean };

/** Accepts the loose stored shape and returns a valid email config, or undefined. */
export function parseStageEmailConfig(value: unknown): StageEmailConfig | undefined {
  if (
    typeof value === "object" &&
    value !== null &&
    "candidateUpdatesEnabled" in value &&
    typeof value.candidateUpdatesEnabled === "boolean"
  ) {
    return { candidateUpdatesEnabled: value.candidateUpdatesEnabled };
  }
  return undefined;
}

/** The stored object with the new values over it, so keys this code does not know survive. */
export function mergeStageEmailConfig(stored: unknown, next: StageEmailConfig) {
  const known = typeof stored === "object" && stored !== null && !Array.isArray(stored) ? stored : {};
  return { ...known, ...next };
}

/** Candidate emails for this stage. A missing or malformed value means enabled. */
export const emailSetting: StageSettingDef<"emailConfig", StageEmailConfig, StageEmailConfig> = {
  id: "email",
  order: 10,
  key: "emailConfig",
  input: jobStageUpdateSchema.shape.emailConfig,
  fromInput: parseStageEmailConfig,
  fromStage: (stored) => parseStageEmailConfig(stored) ?? { candidateUpdatesEnabled: true },
  isSame: (a, b) => a.candidateUpdatesEnabled === b.candidateUpdatesEnabled,
  toColumn: (value, stored) => ({ column: mergeStageEmailConfig(stored, value), changed: true }),
};
