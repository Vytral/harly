import { jobStageUpdateSchema } from "@harly/validators";

import type { StageSettingDef } from "./types";

/** Days by which candidates in this stage are told to expect news. Null uses the workspace value. */
export const candidateResponseDaysSetting: StageSettingDef<"candidateResponseDays", number | null, number | null> = {
  id: "candidate-response-days",
  order: 50,
  key: "candidateResponseDays",
  input: jobStageUpdateSchema.shape.candidateResponseDays,
  fromInput: (value) => value as number | null | undefined,
  fromStage: (stored) => (stored as number | null) ?? null,
  isSame: (a, b) => a === b,
  toColumn: (value, stored) => ({ column: value, changed: value !== (stored ?? null) }),
};
