import { listedSection, tableSection } from "./access-section";
import "server-only";

import { and, asc, eq, inArray, or, sql } from "drizzle-orm";

import { db, workflowNodeExecutions, workflowRuns, workflowRunSteps, workflowTriggerLog } from "@harly/db";

import {
  byRetention,
  excluded,
  handled,
  type AccessContext,
  type CandidateLifecycle,
  type TableTreatments,
} from "./contract";
import { keep } from "./values";

const OF_A_RUN = excluded("belongs to a run, which is handled");
const step: TableTreatments = {
  merge: OF_A_RUN,
  anonymize: byRetention,
  erase: handled,
  export: excluded("automation internals"),
  accessExport: excluded("derived: automation internals; what they did is in the records and the activity"),
};

/** Only `ai_score` runs today; the other two are reserved names. */
const AI_STEPS = ["ai_score", "ai_summarize", "ai_decide"];

/**
 * What AI steps of automations returned about this person: a verdict that only
 * steered a branch is recorded nowhere else.
 */
function aiSteps(context: AccessContext) {
  const { workspaceId, candidateId, applicationIds } = context;
  const theirs = and(
    eq(workflowRuns.workspaceId, workspaceId),
    or(eq(workflowRuns.candidateId, candidateId), inArray(workflowRuns.applicationId, applicationIds)),
  );
  return listedSection(context, "aiSteps", ["workflow_run_steps", "workflow_node_executions"], async () => {
    const [steps, nodes] = await Promise.all([
      db
        .select({
          id: workflowRunSteps.id,
          applicationId: workflowRuns.applicationId,
          step: workflowRunSteps.actionType,
          status: workflowRunSteps.status,
          result: workflowRunSteps.result,
          finishedAt: workflowRunSteps.finishedAt,
        })
        .from(workflowRunSteps)
        .innerJoin(workflowRuns, eq(workflowRuns.id, workflowRunSteps.runId))
        .where(and(theirs, inArray(workflowRunSteps.actionType, AI_STEPS)))
        .orderBy(asc(workflowRunSteps.startedAt), asc(workflowRunSteps.id)),
      db
        .select({
          id: workflowNodeExecutions.id,
          applicationId: workflowRuns.applicationId,
          // The kind of node is in the definition the run was made from.
          step: sql<string>`node.value ->> 'actionType'`,
          status: workflowNodeExecutions.status,
          result: workflowNodeExecutions.output,
          finishedAt: workflowNodeExecutions.finishedAt,
        })
        .from(workflowNodeExecutions)
        .innerJoin(workflowRuns, eq(workflowRuns.id, workflowNodeExecutions.runId))
        .innerJoin(
          sql`lateral jsonb_path_query(${workflowRuns.definitionSnapshot}, '$.**.nodes[*]') as node(value)`,
          sql`node.value ->> 'id' = ${workflowNodeExecutions.nodeId}`,
        )
        .where(and(theirs, sql`node.value ->> 'actionType' in ('ai_score', 'ai_summarize', 'ai_decide')`))
        .orderBy(asc(workflowNodeExecutions.startedAt), asc(workflowNodeExecutions.id)),
    ]);
    const seen = new Set<string>();
    return [...steps, ...nodes]
      .filter((row) => !seen.has(row.id) && seen.add(row.id))
      .map(({ id, ...fields }) => ({ id, fields }));
  });
}

/** Automation runs, their log and the AI drafting jobs (design 06). */
export const automationsLifecycle: CandidateLifecycle = {
  domain: "automations",
  tables: {
    workflow_runs: {
      merge: handled,
      anonymize: byRetention,
      erase: handled,
      export: excluded("automation internals"),
      accessExport: excluded("derived: automation internals; what they did is in the records and the activity"),
    },
    workflow_node_executions: { ...step, accessExport: handled },
    workflow_node_attempts: step,
    workflow_run_steps: { ...step, accessExport: handled },
    workflow_action_effects: step,
    workflow_webhook_receipts: {
      merge: excluded("the sender's event id"),
      anonymize: byRetention,
      erase: handled,
      export: excluded("delivery bookkeeping"),
      accessExport: excluded("delivery bookkeeping"),
    },
    workflow_trigger_log: {
      merge: handled,
      anonymize: excluded("ids and reason codes only, pruned after 30 days"),
      erase: handled,
      export: handled,
      accessExport: handled,
    },
    automation_ai_jobs: {
      merge: excluded("stored payload; it names the merged record, which redirects"),
      anonymize: byRetention,
      erase: handled,
      export: excluded("drafting input of a teammate"),
      accessExport: excluded("work queue: stored drafting input"),
    },
    automation_ai_proposals: {
      merge: excluded("stored payload; it names the merged record, which redirects"),
      anonymize: byRetention,
      erase: handled,
      export: excluded("drafting output of a teammate"),
      accessExport: excluded("derived: drafts a teammate has not applied"),
    },
  },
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
  async erase({ tx, workspaceId, candidateId, applicationIds }) {
    // Their data is already cleared (the retention copies run before this).
    await tx
      .update(workflowRuns)
      .set({ candidateId: null, applicationId: null, updatedAt: keep(workflowRuns.updatedAt) })
      .where(
        and(
          eq(workflowRuns.workspaceId, workspaceId),
          or(
            eq(workflowRuns.candidateId, candidateId),
            applicationIds.length > 0 ? inArray(workflowRuns.applicationId, applicationIds) : undefined,
          ),
        ),
      );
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
  accessExport(context) {
    const { workspaceId, candidateId, applicationIds } = context;
    return [
      aiSteps(context),
      tableSection(context, "automationsNotRun", {
        table: workflowTriggerLog,
        where: and(
          eq(workflowTriggerLog.workspaceId, workspaceId),
          or(eq(workflowTriggerLog.candidateId, candidateId), inArray(workflowTriggerLog.applicationId, applicationIds)),
        ),
      }),
    ];
  },
};
