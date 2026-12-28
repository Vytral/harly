import "server-only";

import { and, asc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";

import {
  db,
  effectiveStageKind,
  isTerminalStageKind,
  jobs,
  jobStages,
  workspaceSettings,
} from "@harly/db";

import { jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";

import type {
  CandidateEmailChanges,
  CandidateEmailSettings,
  StageEmailOverrides,
} from "./email-rules-shared";
import { isRuleInEffect, neverSendsAbove, type StageEmailSetting } from "./policy";

/**
 * Stored stage-email rules and sender, as written in the database. Callers
 * authorize: the settings page and `./email-rules-actions.ts`.
 */

const COLUMNS = {
  policy: "stageEmailPolicy",
  receivedEmail: "applicationReceivedEmail",
  delayMinutes: "stageEmailDelayMinutes",
  senderMode: "candidateSenderMode",
  senderName: "candidateSenderName",
} as const;

export async function getCandidateEmailSettings(
  workspaceId: string,
  database: Pick<typeof db, "select"> = db,
): Promise<CandidateEmailSettings> {
  const [row] = await database
    .select({
      policy: workspaceSettings.stageEmailPolicy,
      receivedEmail: workspaceSettings.applicationReceivedEmail,
      delayMinutes: workspaceSettings.stageEmailDelayMinutes,
      senderMode: workspaceSettings.candidateSenderMode,
      senderName: workspaceSettings.candidateSenderName,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row ?? { policy: null, receivedEmail: null, delayMinutes: null, senderMode: null, senderName: null };
}

export type SaveCandidateEmailResult =
  | {
      ok: true;
      settings: CandidateEmailSettings;
      /** What this save really changed, for the audit entry. */
      changed: Partial<Record<keyof CandidateEmailSettings, { from: unknown; to: unknown }>>;
    }
  | { ok: false; settings: CandidateEmailSettings };

/**
 * Writes the changed fields only. Refused as a whole when somebody else changed
 * one of them meanwhile; repeating a save that already happened succeeds.
 */
export async function saveCandidateEmailSettings(
  workspaceId: string,
  changes: CandidateEmailChanges,
): Promise<SaveCandidateEmailResult> {
  const keys = (Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]).filter((key) => changes[key]);
  if (keys.length === 0) {
    return { ok: true, settings: await getCandidateEmailSettings(workspaceId), changed: {} };
  }
  return db.transaction(async (tx) => {
    await tx.insert(workspaceSettings).values({ organizationId: workspaceId }).onConflictDoNothing();
    await tx
      .select({ id: workspaceSettings.organizationId })
      .from(workspaceSettings)
      .where(eq(workspaceSettings.organizationId, workspaceId))
      .for("update");
    const current = await getCandidateEmailSettings(workspaceId, tx);

    const set: Record<string, unknown> = {};
    const changed: Extract<SaveCandidateEmailResult, { ok: true }>["changed"] = {};
    for (const key of keys) {
      const { from, to } = changes[key]!;
      const next = key === "senderName" ? (to as string | null)?.trim() || null : to;
      if (current[key] === next) continue;
      if (current[key] !== from) return { ok: false as const, settings: current };
      set[COLUMNS[key]] = next;
      changed[key] = { from, to: next };
    }
    if (Object.keys(set).length > 0) {
      await tx
        .update(workspaceSettings)
        .set({ ...set, updatedAt: new Date() })
        .where(eq(workspaceSettings.organizationId, workspaceId));
    }
    return { ok: true as const, settings: await getCandidateEmailSettings(workspaceId, tx), changed };
  });
}

/** A workspace that hides application status sends no stage update at all. */
export async function isApplicationStatusHidden(
  workspaceId: string,
  database: Pick<typeof db, "select"> = db,
): Promise<boolean> {
  const [row] = await database
    .select({ show: workspaceSettings.portalShowApplicationStatus })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return row?.show === false;
}

/** Jobs and stages with their own rule, among the jobs this member can see. */
export async function listStageEmailOverrides(
  actor: WorkspaceSearchActor,
): Promise<StageEmailOverrides> {
  const { workspaceId } = actor;
  const rows = await db
    .select({
      jobId: jobs.id,
      title: jobs.title,
      jobRule: jobs.stageEmailMode,
      stageId: jobStages.id,
      stageName: jobStages.name,
      stageKind: jobStages.kind,
      stageRule: jobStages.emailMode,
    })
    .from(jobs)
    .leftJoin(
      jobStages,
      and(
        eq(jobStages.jobId, jobs.id),
        eq(jobStages.workspaceId, workspaceId),
        isNull(jobStages.archivedAt),
        isNotNull(jobStages.emailMode),
      ),
    )
    .where(
      and(
        eq(jobs.workspaceId, workspaceId),
        isNull(jobs.deletedAt),
        or(isNotNull(jobs.stageEmailMode), isNotNull(jobStages.id)),
        jobScopeSql(actor),
      ),
    )
    .orderBy(asc(sql`lower(${jobs.title})`), asc(jobs.id), asc(jobStages.order));

  const byJob = new Map<string, StageEmailOverrides["jobs"][number]>();
  for (const row of rows) {
    const job = byJob.get(row.jobId) ?? { id: row.jobId, title: row.title, rule: row.jobRule, stages: [] };
    // Outcome stages send no stage update, so a rule left on one says nothing.
    if (row.stageId && row.stageRule && !isTerminalStageKind(effectiveStageKind({ kind: row.stageKind, name: row.stageName! }))) {
      job.stages.push({ id: row.stageId, name: row.stageName!, rule: row.stageRule });
    }
    byJob.set(row.jobId, job);
  }
  const listed = [...byJob.values()].filter((job) => job.rule || job.stages.length > 0);
  return {
    jobCount: listed.filter((job) => job.rule).length,
    stageCount: listed.reduce((total, job) => total + job.stages.length, 0),
    jobs: listed,
  };
}

/**
 * `false` when somebody else changed the job's rule meanwhile, or the workspace
 * now never sends and the rule asked for is looser than that.
 */
export async function setJobStageEmailRule(input: {
  workspaceId: string;
  jobId: string;
  from: StageEmailSetting | null;
  to: StageEmailSetting | null;
}): Promise<boolean> {
  const inJob = and(eq(jobs.workspaceId, input.workspaceId), eq(jobs.id, input.jobId), isNull(jobs.deletedAt));
  if (input.from !== input.to) {
    const { policy } = await getCandidateEmailSettings(input.workspaceId);
    if (!isRuleInEffect(input.to, neverSendsAbove("job", { workspace: policy }))) return false;
  }
  const updated = await db
    .update(jobs)
    .set({ stageEmailMode: input.to })
    .where(and(inJob, sql`${jobs.stageEmailMode} is not distinct from ${input.from}`))
    .returning({ id: jobs.id });
  if (updated.length > 0) return true;
  const [current] = await db.select({ rule: jobs.stageEmailMode }).from(jobs).where(inJob).limit(1);
  return current !== undefined && current.rule === input.to;
}

export async function getStageEmailRules(workspaceId: string, jobId: string) {
  const [job] = await db
    .select({ rule: jobs.stageEmailMode })
    .from(jobs)
    .where(and(eq(jobs.workspaceId, workspaceId), eq(jobs.id, jobId)))
    .limit(1);
  const { policy } = await getCandidateEmailSettings(workspaceId);
  return { workspace: policy, job: job?.rule ?? null };
}
