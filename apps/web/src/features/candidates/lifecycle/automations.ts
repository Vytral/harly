import "server-only";

import { and, asc, eq, inArray, or, sql, type SQL } from "drizzle-orm";

import {
  automationAiJobs,
  automationAiProposals,
  db,
  workflowActionEffects,
  workflowNodeAttempts,
  workflowNodeExecutions,
  workflowRuns,
  workflowRunSteps,
  workflowTriggerLog,
} from "@harly/db";

import {
  cascade,
  excluded,
  handled,
  type CandidateLifecycle,
  type PayloadSource,
  type RemovalContext,
  type TableTreatments,
  type Tx,
} from "./contract";
import { keep } from "./values";

const RUNS: PayloadSource = {
  name: "workflowRuns",
  table: workflowRuns,
  columns: [workflowRuns.triggerPayload, workflowRuns.contextSnapshot],
};
const AI_JOBS: PayloadSource = {
  name: "automationAiJobs",
  table: automationAiJobs,
  columns: [automationAiJobs.input, automationAiJobs.result],
};
const AI_PROPOSALS: PayloadSource = {
  name: "automationAiProposals",
  table: automationAiProposals,
  columns: [automationAiProposals.simulation],
};

const OF_A_RUN = excluded("belongs to a run, which is handled");
const step: TableTreatments = {
  merge: OF_A_RUN,
  anonymize: handled,
  erase: handled,
  export: excluded("automation internals"),
};

/** Runs about this candidate keep their status and dates, not their data. */
async function clearRuns(tx: Tx, about: SQL) {
  const runs = await tx.select({ id: workflowRuns.id }).from(workflowRuns).where(about).for("update");
  const runIds = runs.map((row) => row.id);
  if (runIds.length === 0) return;

  // An unfinished run has nothing left to act on once its data is gone.
  const now = new Date();
  const cancelled = await tx
    .update(workflowRuns)
    .set({
      status: "cancelled",
      logicalStatus: sql`case when ${workflowRuns.engineVersion} = 2 then 'cancelled' else ${workflowRuns.logicalStatus} end`,
      cancelRequestedAt: now,
      cancelledAt: now,
      finishedAt: now,
      lockedAt: null,
      lockedBy: null,
      leaseUntil: null,
      heartbeatAt: null,
    })
    .where(and(inArray(workflowRuns.id, runIds), eq(workflowRuns.status, "running")))
    .returning({ id: workflowRuns.id });
  if (cancelled.length > 0) {
    await tx
      .update(workflowNodeExecutions)
      .set({ status: "cancelled", finishedAt: now })
      .where(
        and(
          inArray(workflowNodeExecutions.runId, cancelled.map((row) => row.id)),
          inArray(workflowNodeExecutions.status, ["pending", "running", "waiting"]),
        ),
      );
  }

  await tx
    .update(workflowRuns)
    .set({
      triggerPayload: {},
      contextSnapshot: null,
      conditionResult: null,
      error: null,
      updatedAt: keep(workflowRuns.updatedAt),
    })
    .where(inArray(workflowRuns.id, runIds));
  const executions = await tx
    .update(workflowNodeExecutions)
    .set({
      inputSnapshot: null,
      output: null,
      errorDetails: null,
      waitingKind: null,
      waitingEventName: null,
      waitingResourceId: null,
      waitingResourceType: null,
      updatedAt: keep(workflowNodeExecutions.updatedAt),
    })
    .where(inArray(workflowNodeExecutions.runId, runIds))
    .returning({ id: workflowNodeExecutions.id });
  if (executions.length > 0) {
    await tx
      .update(workflowNodeAttempts)
      .set({ errorDetails: null })
      .where(inArray(workflowNodeAttempts.executionId, executions.map((row) => row.id)));
  }
  await tx
    .update(workflowRunSteps)
    .set({ actionInput: {}, result: null })
    .where(inArray(workflowRunSteps.runId, runIds));
  await tx
    .update(workflowActionEffects)
    .set({ result: null, error: null, updatedAt: keep(workflowActionEffects.updatedAt) })
    .where(inArray(workflowActionEffects.runId, runIds));
}

/** Runs that say in their subject columns who they are about. */
const runSubject = ({ workspaceId, candidateId, applicationIds }: RemovalContext) =>
  and(
    eq(workflowRuns.workspaceId, workspaceId),
    or(
      eq(workflowRuns.candidateId, candidateId),
      applicationIds.length > 0 ? inArray(workflowRuns.applicationId, applicationIds) : undefined,
    ),
  )!;

/** The automation and AI copies of the candidate's data. */
async function clearCopies(context: RemovalContext) {
  const { tx, mentions } = context;
  await tx
    .update(automationAiJobs)
    .set({ input: {}, result: null, error: null, updatedAt: keep(automationAiJobs.updatedAt) })
    .where(mentions(AI_JOBS));
  await tx
    .update(automationAiProposals)
    .set({ simulation: null, updatedAt: keep(automationAiProposals.updatedAt) })
    .where(mentions(AI_PROPOSALS));
  // By its columns too: a run created after the batch was searched is caught.
  await clearRuns(tx, or(mentions(RUNS), runSubject(context))!);
}

/** Automation runs, their log and the AI drafting jobs (design 06). */
export const automationsLifecycle: CandidateLifecycle = {
  domain: "automations",
  tables: {
    workflow_runs: {
      merge: handled,
      anonymize: handled,
      erase: handled,
      export: excluded("automation internals"),
    },
    workflow_node_executions: step,
    workflow_node_attempts: step,
    workflow_run_steps: step,
    workflow_action_effects: step,
    workflow_trigger_log: {
      merge: handled,
      anonymize: excluded("ids and reason codes only, pruned after 30 days"),
      erase: handled,
      export: handled,
    },
    automation_ai_jobs: {
      merge: excluded("stored payload; it names the merged record, which redirects"),
      anonymize: handled,
      erase: handled,
      export: excluded("drafting input of a teammate"),
    },
    automation_ai_proposals: {
      merge: excluded("stored payload; it names the merged record, which redirects"),
      anonymize: handled,
      erase: handled,
      export: excluded("drafting output of a teammate"),
    },
  },
  payloads: [RUNS, AI_JOBS, AI_PROPOSALS],
  async merge({ tx, workspaceId, survivorId, duplicateId }) {
    await tx
      .update(workflowRuns)
      .set({ candidateId: survivorId, updatedAt: keep(workflowRuns.updatedAt) })
      .where(and(eq(workflowRuns.workspaceId, workspaceId), eq(workflowRuns.candidateId, duplicateId)));
    // One row per workflow, record, reason and day.
    await tx.execute(sql`
      delete from workflow_trigger_log dup using workflow_trigger_log kept
      where dup.workspace_id = ${workspaceId} and kept.workspace_id = ${workspaceId}
        and dup.candidate_id = ${duplicateId} and kept.candidate_id = ${survivorId}
        and dup.application_id is null and kept.application_id is null
        and dup.workflow_id = kept.workflow_id and dup.reason = kept.reason
        and dup.occurred_on = kept.occurred_on
    `);
    await tx
      .update(workflowTriggerLog)
      .set({ candidateId: survivorId })
      .where(and(eq(workflowTriggerLog.workspaceId, workspaceId), eq(workflowTriggerLog.candidateId, duplicateId)));
  },
  anonymizeExtended: clearCopies,
  async erase(context) {
    const { tx, workspaceId, candidateId, applicationIds } = context;
    await clearCopies(context);
    await tx
      .update(workflowRuns)
      .set({ candidateId: null, applicationId: null, updatedAt: keep(workflowRuns.updatedAt) })
      .where(runSubject(context));
    await tx.delete(workflowTriggerLog).where(
      and(
        eq(workflowTriggerLog.workspaceId, workspaceId),
        or(
          eq(workflowTriggerLog.candidateId, candidateId),
          applicationIds.length > 0 ? inArray(workflowTriggerLog.applicationId, applicationIds) : undefined,
        ),
      ),
    );
  },
  async export({ workspaceId, candidateId, applicationIds, heldApplicationIds }) {
    const rows = await db
      .select({
        applicationId: workflowTriggerLog.applicationId,
        trigger: workflowTriggerLog.triggerEvent,
        reason: workflowTriggerLog.reason,
        date: workflowTriggerLog.occurredOn,
      })
      .from(workflowTriggerLog)
      .where(
        and(
          eq(workflowTriggerLog.workspaceId, workspaceId),
          or(
            eq(workflowTriggerLog.candidateId, candidateId),
            applicationIds.length > 0 ? inArray(workflowTriggerLog.applicationId, applicationIds) : undefined,
          ),
        ),
      )
      .orderBy(asc(workflowTriggerLog.createdAt), asc(workflowTriggerLog.id));
    return {
      // An automation held back by a rejection would reveal it.
      automationsNotRun: rows.filter(
        (row) => !(row.applicationId ? heldApplicationIds.has(row.applicationId) : heldApplicationIds.size > 0),
      ),
    };
  },
};
