import "server-only";

import { and, asc, eq, isNull } from "drizzle-orm";

import { ApiError } from "@harly/api";
import { db, effectiveStageKind, isTerminalStageKind, jobs, jobStages, type StageKind } from "@harly/db";

import { parseStageEmailConfig, updateStage } from "@/features/pipeline/stage-lifecycle";
import { logAuditEvent } from "@/lib/audit-log";

import {
  getCandidateEmailSettings,
  isApplicationStatusHidden,
  setJobStageEmailRule,
} from "./email-rules";
import { DEFAULT_DELAY_MINUTES, RULE_NOT_ALLOWED_CODE, ruleInForce } from "./email-rules-shared";
import {
  isRuleInEffect,
  neverSendsAbove,
  type StageEmailMode,
  type StageEmailSetting,
} from "./policy";

/**
 * A job's stage email rules as REST and MCP read and write them. Callers
 * authorize (`jobs:view` to read, `jobs:edit` to write, and the job in scope).
 */

export type EmailRuleInForce = {
  /** `legacy`: nobody chose a rule, so the behaviour of 0.6 applies. */
  mode: StageEmailMode;
  /** Where the rule comes from; `none` with `legacy`. */
  source: "stage" | "job" | "workspace" | "none";
};

export type JobEmailPolicy = {
  jobId: string;
  workspaceRule: StageEmailSetting | null;
  jobRule: StageEmailSetting | null;
  /** False when `jobRule` is stored but the workspace never sends. */
  jobRuleInEffect: boolean;
  /** The rule of the job's stages that have none of their own. */
  effective: EmailRuleInForce;
  /** How long an `automatic` stage email waits, and can be cancelled. */
  delayMinutes: number;
  /** The workspace hides application status, so no stage update is sent at all. */
  statusHidden: boolean;
  stages: Array<{
    stageId: string;
    name: string;
    kind: StageKind;
    rule: StageEmailSetting | null;
    /** False when `rule` is stored but the job or the workspace never sends. */
    ruleInEffect: boolean;
    candidateUpdatesEnabled: boolean;
    /** Null for hired, rejected and withdrawn stages, which have no stage email. */
    effective: EmailRuleInForce | null;
    /** Whether a forward move here by REST or MCP that says nothing emails the candidate. */
    emailsByDefault: boolean;
    /** `emailsByDefault` also needs a sent offer for the application. */
    requiresSentOffer: boolean;
  }>;
};

function inForce(rules: Parameters<typeof ruleInForce>[0]): EmailRuleInForce {
  const { mode, source } = ruleInForce(rules);
  return { mode, source: mode === "legacy" ? "none" : source };
}

async function findJob(workspaceId: string, jobId: string) {
  const [job] = await db
    .select({ rule: jobs.stageEmailMode })
    .from(jobs)
    .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.id, jobId), isNull(jobs.deletedAt)))
    .limit(1);
  if (!job) throw ApiError.notFound("Job not found.");
  return job;
}

const activeStages = (workspaceId: string, jobId: string) =>
  and(
    eq(jobStages.workspaceId, workspaceId),
    eq(jobStages.jobId, jobId),
    isNull(jobStages.archivedAt),
  );

export async function getJobEmailPolicy(
  workspaceId: string,
  jobId: string,
): Promise<JobEmailPolicy> {
  const job = await findJob(workspaceId, jobId);
  const [settings, statusHidden, stages] = await Promise.all([
    getCandidateEmailSettings(workspaceId),
    isApplicationStatusHidden(workspaceId),
    db
      .select()
      .from(jobStages)
      .where(activeStages(workspaceId, jobId))
      .orderBy(asc(jobStages.order)),
  ]);
  const rules = { workspace: settings.policy, job: job.rule };
  return {
    jobId,
    workspaceRule: settings.policy,
    jobRule: job.rule,
    jobRuleInEffect: isRuleInEffect(job.rule, neverSendsAbove("job", rules)),
    effective: inForce(rules),
    delayMinutes: settings.delayMinutes ?? DEFAULT_DELAY_MINUTES,
    statusHidden,
    stages: stages.map((stage) => {
      const kind = effectiveStageKind(stage);
      const enabled =
        parseStageEmailConfig(stage.emailConfig)?.candidateUpdatesEnabled ?? true;
      const effective = isTerminalStageKind(kind)
        ? null
        : inForce({ ...rules, stage: stage.emailMode });
      const emailsByDefault =
        !statusHidden &&
        enabled &&
        (effective?.mode === "legacy" || effective?.mode === "automatic");
      return {
        stageId: stage.id,
        name: stage.name,
        kind,
        rule: stage.emailMode,
        ruleInEffect: isRuleInEffect(stage.emailMode, neverSendsAbove("stage", rules)),
        candidateUpdatesEnabled: enabled,
        effective,
        emailsByDefault,
        requiresSentOffer: emailsByDefault && kind === "offer",
      };
    }),
  };
}

type RuleWrite = {
  workspaceId: string;
  jobId: string;
  /** Null inherits from the level above. */
  rule: StageEmailSetting | null;
  actorUserId: string;
  surface: "api" | "mcp";
};

/** "Never" above cannot be loosened: say what is in force and where from. */
function assertRuleAllowed(rule: StageEmailSetting | null, above: "workspace" | "job" | null) {
  if (isRuleInEffect(rule, above)) return;
  throw ApiError.unprocessable(
    `Stage emails are set to never send by the ${above}, so this can only be "never" or null. Rule in force: never, from the ${above}.`,
    { code: RULE_NOT_ALLOWED_CODE, rule: "never", source: above },
  );
}

const audit = (
  input: RuleWrite,
  resource: { type: "job" | "job_stage"; id: string },
  from: StageEmailSetting | null,
) =>
  logAuditEvent({
    workspaceId: input.workspaceId,
    actorId: input.actorUserId,
    action: "job.stage_email_rule_updated",
    resourceType: resource.type,
    resourceId: resource.id,
    severity: "info",
    metadata: {
      jobId: input.jobId,
      from: from ?? "inherit",
      to: input.rule ?? "inherit",
      surface: input.surface,
    },
  });

export async function setJobEmailRule(input: RuleWrite): Promise<JobEmailPolicy> {
  const { rule: from } = await findJob(input.workspaceId, input.jobId);
  const { policy } = await getCandidateEmailSettings(input.workspaceId);
  assertRuleAllowed(input.rule, neverSendsAbove("job", { workspace: policy }));
  if (from !== input.rule) {
    const saved = await setJobStageEmailRule({
      workspaceId: input.workspaceId,
      jobId: input.jobId,
      from,
      to: input.rule,
    });
    if (!saved) throw ApiError.conflict("The job's email rule changed; retry the request.");
    await audit(input, { type: "job", id: input.jobId }, from);
  }
  return getJobEmailPolicy(input.workspaceId, input.jobId);
}

export async function setStageEmailRule(
  input: RuleWrite & { stageId: string },
): Promise<JobEmailPolicy> {
  const job = await findJob(input.workspaceId, input.jobId);
  const [stage] = await db
    .select()
    .from(jobStages)
    .where(and(activeStages(input.workspaceId, input.jobId), eq(jobStages.id, input.stageId)))
    .limit(1);
  if (!stage) throw ApiError.notFound("Stage not found.");
  if (input.rule && isTerminalStageKind(effectiveStageKind(stage))) {
    throw ApiError.unprocessable(
      "Hired, rejected and withdrawn stages send no stage email, so they take no rule.",
      { code: "stage_has_no_stage_email" },
    );
  }
  const { policy } = await getCandidateEmailSettings(input.workspaceId);
  assertRuleAllowed(input.rule, neverSendsAbove("stage", { workspace: policy, job: job.rule }));
  if (stage.emailMode !== input.rule) {
    await updateStage({
      workspaceId: input.workspaceId,
      jobId: input.jobId,
      stageId: input.stageId,
      actorUserId: input.actorUserId,
      patch: { emailMode: { from: stage.emailMode, to: input.rule } },
    });
    await audit(input, { type: "job_stage", id: input.stageId }, stage.emailMode);
  }
  return getJobEmailPolicy(input.workspaceId, input.jobId);
}
