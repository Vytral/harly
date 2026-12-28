import type { jobStages, StageTeamNotice } from "@harly/db";

import type { StageEmailSetting } from "@/features/comms/policy";

import { candidateNextStepSetting } from "./candidate-next-step";
import { candidateResponseDaysSetting } from "./candidate-response-days";
import { emailSetting, type StageEmailConfig } from "./email";
import { emailRuleSetting, type StageEmailRuleChange } from "./email-rule";
import { interviewTypeSetting } from "./interview-type";
import { publicNameSetting } from "./public-name";
import { slaSetting } from "./sla";
import { teamNoticeSetting, type StageTeamNoticeChange } from "./team-notice";

/**
 * The data half of `jobStageSections` (`./index.ts`). All sections share one
 * save: `updateJobStageAction` and then `updateStage`, one patch, one
 * transaction. Keys a section does not put in the patch are left alone.
 *
 * To add a section: get the column from the schema owner, create `./<name>.ts`
 * (a `StageSettingDef`) and `./<name>.fields.tsx`, then add the def and its
 * value here (`settings`, `StageSettingValues`, `StageSettingPatch`), the
 * fields to `./index.ts`, and the column to `features/pipeline/stage-copy.ts`.
 * The public API patch (`features/pipeline/service.ts`) is opt-in.
 */
export const stageSettings = [
  emailSetting,
  emailRuleSetting,
  teamNoticeSetting,
  publicNameSetting,
  slaSetting,
  candidateNextStepSetting,
  candidateResponseDaysSetting,
  interviewTypeSetting,
] as const;

/** What the editor holds for each section. */
export type StageSettingValues = {
  emailConfig: StageEmailConfig;
  emailMode: StageEmailSetting | null;
  teamNotice: StageTeamNotice | null;
  publicName: string | null;
  slaDays: number | null;
  candidateNextStep: string | null;
  candidateResponseDays: number | null;
  interviewTemplateId: string | null;
};

/** What one save may change. */
export type StageSettingPatch = {
  emailConfig?: StageEmailConfig;
  emailMode?: StageEmailRuleChange;
  teamNotice?: StageTeamNoticeChange;
  publicName?: string | null;
  slaDays?: number | null;
  candidateNextStep?: string | null;
  candidateResponseDays?: number | null;
  interviewTemplateId?: string | null;
};

type Key = keyof StageSettingValues;
type Def = {
  key: Key;
  input: (typeof stageSettings)[number]["input"];
  fromInput: (value: unknown) => unknown;
  fromStage: (stored: unknown) => unknown;
  isSame: (a: never, b: never) => boolean;
  toColumn: (value: never, stored: unknown) => { column: unknown; changed: boolean; conflict?: boolean };
};
const defs: readonly Def[] = stageSettings;

/** The zod shape the sections add to the shared save's input. */
export function stageSettingInputShape() {
  return Object.fromEntries(defs.map((def) => [def.key, def.input])) as {
    emailConfig: (typeof emailSetting)["input"];
    emailMode: (typeof emailRuleSetting)["input"];
    teamNotice: (typeof teamNoticeSetting)["input"];
    publicName: (typeof publicNameSetting)["input"];
    slaDays: (typeof slaSetting)["input"];
    candidateNextStep: (typeof candidateNextStepSetting)["input"];
    candidateResponseDays: (typeof candidateResponseDaysSetting)["input"];
    interviewTemplateId: (typeof interviewTypeSetting)["input"];
  };
}

export function stageSettingPatch(input: Partial<Record<Key, unknown>>): StageSettingPatch {
  return Object.fromEntries(defs.map((def) => [def.key, def.fromInput(input[def.key])]));
}

export function readStageSettings(stage: Partial<Record<Key, unknown>>): StageSettingValues {
  return Object.fromEntries(defs.map((def) => [def.key, def.fromStage(stage[def.key])])) as StageSettingValues;
}

export function sameStageSettings(a: StageSettingValues, b: StageSettingValues): boolean {
  return defs.every((def) => def.isSame(a[def.key] as never, b[def.key] as never));
}

/** The columns a patch writes, and the keys that count as changed (for the activity entry). */
export function stageSettingWrites(patch: StageSettingPatch, stored: Partial<Record<Key, unknown>>) {
  const columns: Partial<Record<Key, unknown>> = {};
  const changes: Key[] = [];
  let conflict = false;
  for (const def of defs) {
    const value = patch[def.key];
    if (value === undefined) continue;
    const write = def.toColumn(value as never, stored[def.key]);
    columns[def.key] = write.column;
    if (write.changed) changes.push(def.key);
    conflict ||= write.conflict === true;
  }
  // `columns` holds what goes to the database: the rule's column takes the new value alone.
  return { columns: columns as Partial<typeof jobStages.$inferInsert>, changes, conflict };
}
