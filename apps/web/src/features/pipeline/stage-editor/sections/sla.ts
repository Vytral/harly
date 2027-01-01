import { jobStageUpdateSchema } from "@harly/validators";

import type { StageSettingDef } from "./types";

/** Days before an active application in this stage counts as over SLA. Null uses the default. */
export const slaSetting: StageSettingDef<"slaDays", number | null, number | null> = {
  id: "sla",
  order: 30,
  key: "slaDays",
  input: jobStageUpdateSchema.shape.slaDays,
  fromInput: (value) => value as number | null | undefined,
  fromStage: (stored) => stored as number | null,
  isSame: (a, b) => a === b,
  toColumn: (value, stored) => ({ column: value, changed: value !== stored }),
};

/** The patch value for typed days, or undefined when unchanged or not a number from 1 to 365. */
export function slaChange(draft: string, stored: number | null): number | null | undefined {
  const raw = draft.trim();
  const parsed = raw === "" ? null : Number(raw);
  if (parsed !== null && (!Number.isInteger(parsed) || parsed < 1 || parsed > 365)) return undefined;
  return parsed === stored ? undefined : parsed;
}
