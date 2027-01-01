import { z } from "zod";

import { supportedEmailLocales } from "@harly/config/email-locale";

import {
  stageRuleInForce,
  type RuleSource,
  type StageEmailMode,
  type StageEmailSetting,
} from "./policy";

export type { RuleSource } from "./policy";

export const STAGE_EMAIL_SETTINGS = ["ask", "automatic", "never"] as const satisfies readonly StageEmailSetting[];
/** The waits offered in `automatic` mode; a stored value outside them is shown too. */
export const DELAY_CHOICES = [0, 2, 10] as const;
export const DEFAULT_DELAY_MINUTES = 2;
export const SENDER_NAME_MAX = 80;

const setting = z.enum(STAGE_EMAIL_SETTINGS);
const senderMode = z.enum(["member", "workspace"]);
const change = <From extends z.ZodType, To extends z.ZodType>(from: From, to: To) =>
  z.object({ from, to }).strict().optional();

/**
 * Only what somebody changed, each with the value they were looking at. No field
 * can be set back to "never chosen", so a save cannot write it, or the policy,
 * by accident.
 */
export const candidateEmailChangesSchema = z
  .object({
    policy: change(setting.nullable(), setting),
    receivedEmail: change(z.boolean().nullable(), z.boolean()),
    delayMinutes: change(z.number().int().nullable(), z.number().int().min(0).max(1440)),
    senderMode: change(senderMode.nullable(), senderMode),
    senderName: change(z.string().nullable(), z.string().trim().max(SENDER_NAME_MAX).nullable()),
  })
  .strict();

export type CandidateEmailChanges = z.infer<typeof candidateEmailChangesSchema>;

/** The stored columns: NULL was never chosen. */
export type CandidateEmailSettings = {
  policy: StageEmailSetting | null;
  /** NULL: the confirmation is sent. */
  receivedEmail: boolean | null;
  delayMinutes: number | null;
  senderMode: "member" | "workspace" | null;
  senderName: string | null;
};

export const jobStageEmailRuleSchema = z.object({
  jobId: z.uuid(),
  from: setting.nullable(),
  to: setting.nullable(),
});

export const stageEmailRuleChangeSchema = z.object({ from: setting.nullable(), to: setting.nullable() }).optional();

export const previewLocaleSchema = z.enum(supportedEmailLocales);

export type StageEmailRules = {
  workspace: StageEmailSetting | null;
  job: StageEmailSetting | null;
  /** The viewer may open the workspace setting, so it is worth linking to. */
  canChangeWorkspace?: boolean;
};

/** The rule in force and the level it comes from; `legacy` when nobody chose one. */
export function ruleInForce(rules: StageEmailRules & { stage?: StageEmailSetting | null }): {
  mode: StageEmailMode;
  source: RuleSource;
} {
  return stageRuleInForce(rules);
}

/** The stable code of a refusal to set a rule looser than the level above. */
export const RULE_NOT_ALLOWED_CODE = "stage_email_rule_not_allowed";

export type StageEmailOverrides = {
  jobCount: number;
  stageCount: number;
  jobs: Array<{
    id: string;
    title: string;
    rule: StageEmailSetting | null;
    stages: Array<{ id: string; name: string; rule: StageEmailSetting }>;
  }>;
};
