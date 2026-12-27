import { jobStageUpdateSchema } from "@harly/validators";

import type { StageSettingDef } from "./types";

/** What candidates read about what happens next. Null or blank shows them nothing extra. */
export const candidateNextStepSetting: StageSettingDef<"candidateNextStep", string | null, string | null> = {
  id: "candidate-next-step",
  order: 40,
  key: "candidateNextStep",
  input: jobStageUpdateSchema.shape.candidateNextStep,
  fromInput: (value) => value as string | null | undefined,
  fromStage: (stored) => (stored as string | null) ?? null,
  isSame: (a, b) => a === b,
  toColumn: (value, stored) => {
    const column = value?.trim() || null;
    return { column, changed: column !== (stored ?? null) };
  },
};

/** The patch value for typed text, or undefined when it did not change. */
export function candidateNextStepChange(draft: string, stored: string | null): string | null | undefined {
  const next = draft.trim() || null;
  return next === stored ? undefined : next;
}
