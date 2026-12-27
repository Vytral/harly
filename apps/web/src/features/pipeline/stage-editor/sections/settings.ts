import { candidateNextStepSetting } from "./candidate-next-step";
import { candidateResponseDaysSetting } from "./candidate-response-days";
import { emailSetting, type StageEmailConfig } from "./email";
import { publicNameSetting } from "./public-name";
import { slaSetting } from "./sla";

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
  publicNameSetting,
  slaSetting,
  candidateNextStepSetting,
  candidateResponseDaysSetting,
] as const;

/** What the editor holds for each section. */
export type StageSettingValues = {
  emailConfig: StageEmailConfig;
  publicName: string | null;
  slaDays: number | null;
  candidateNextStep: string | null;
  candidateResponseDays: number | null;
};

/** What one save may change. */
export type StageSettingPatch = {
  emailConfig?: StageEmailConfig;
  publicName?: string | null;
  slaDays?: number | null;
  candidateNextStep?: string | null;
  candidateResponseDays?: number | null;
};

type Key = keyof StageSettingValues;
type Def = {
  key: Key;
  input: (typeof stageSettings)[number]["input"];
  fromInput: (value: unknown) => unknown;
  fromStage: (stored: unknown) => unknown;
  isSame: (a: never, b: never) => boolean;
  toColumn: (value: never, stored: unknown) => { column: unknown; changed: boolean };
};
const defs: readonly Def[] = stageSettings;

/** The zod shape the sections add to the shared save's input. */
export function stageSettingInputShape() {
  return Object.fromEntries(defs.map((def) => [def.key, def.input])) as {
    emailConfig: (typeof emailSetting)["input"];
    publicName: (typeof publicNameSetting)["input"];
    slaDays: (typeof slaSetting)["input"];
    candidateNextStep: (typeof candidateNextStepSetting)["input"];
    candidateResponseDays: (typeof candidateResponseDaysSetting)["input"];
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
  for (const def of defs) {
    const value = patch[def.key];
    if (value === undefined) continue;
    const write = def.toColumn(value as never, stored[def.key]);
    columns[def.key] = write.column;
    if (write.changed) changes.push(def.key);
  }
  return { columns: columns as StageSettingPatch, changes };
}
