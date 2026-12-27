import { z } from "zod";

import type { StageSettingDef } from "./types";

/** The interview type offered first at this stage. Null follows the job's. */
export const interviewTypeSetting: StageSettingDef<"interviewTemplateId", string | null, string | null> = {
  id: "interview-type",
  order: 60,
  key: "interviewTemplateId",
  input: z.uuid().nullish(),
  fromInput: (value) => value as string | null | undefined,
  fromStage: (stored) => (stored as string | null | undefined) ?? null,
  isSame: (a, b) => a === b,
  toColumn: (value, stored) => ({ column: value, changed: value !== (stored ?? null) }),
};
