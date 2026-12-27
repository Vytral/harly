import { stageEmailRuleChangeSchema } from "@/features/comms/email-rules-shared";
import type { StageEmailSetting } from "@/features/comms/policy";

import type { StageSettingDef } from "./types";

/** `from` is the value the person was looking at: a save over somebody else's is refused. */
export type StageEmailRuleChange = { from: StageEmailSetting | null; to: StageEmailSetting | null };

/** This stage's own stage-email rule; null follows the job, then the workspace. */
export const emailRuleSetting: StageSettingDef<"emailMode", StageEmailSetting | null, StageEmailRuleChange> = {
  id: "email-rule",
  order: 15,
  key: "emailMode",
  input: stageEmailRuleChangeSchema,
  fromInput: (value) => value as StageEmailRuleChange | undefined,
  fromStage: (stored) => (stored as StageEmailSetting | null | undefined) ?? null,
  isSame: (a, b) => a === b,
  toColumn: ({ from, to }, stored) => {
    const current = (stored as StageEmailSetting | null | undefined) ?? null;
    return { column: to, changed: to !== current, conflict: to !== current && from !== current };
  },
};
