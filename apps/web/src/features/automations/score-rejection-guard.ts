import "server-only";

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";

import {
  db,
  effectiveStageKind,
  jobStages,
  workflowDefinitionVersions,
  workflowNodeExecutions,
  workflowRuns,
} from "@harly/db";

import { compileGraph } from "./definition/compile";
import type { WorkflowGraphV2 } from "./definition/schema-v2";
import { resolveMoveDestination } from "./registry";
import type { NodeOutcome } from "./runtime/advance";
import { executedPath } from "./runtime/executed-path";
import { conditionsSchema } from "./schema";
import {
  conditionsUseEvaluation,
  isEvaluationTrigger,
  isStaticRejection,
  literalInput,
  scoreGateOf,
} from "./score-rejection-policy";

/** Database side of `score-rejection-policy.ts`. */

type Executor = Pick<typeof db, "select">;

/** Whether running this action would reject the applicant or erase their data. */
export async function actionRejects(
  input: {
    workspaceId: string;
    triggerPayload: Record<string, unknown>;
    actionType: string;
    input: Record<string, unknown>;
  },
  database: typeof db = db,
): Promise<boolean> {
  if (isStaticRejection(input.actionType, input.input)) return true;
  if (input.actionType !== "move_stage") return false;
  const stageId = await resolveMoveDestination({
    workspaceId: input.workspaceId,
    database,
    triggerPayload: input.triggerPayload,
    config: input.input,
  });
  if (!stageId) return false;
  const [stage] = await database
    .select()
    .from(jobStages)
    .where(and(eq(jobStages.workspaceId, input.workspaceId), eq(jobStages.id, stageId)))
    .limit(1);
  return stage ? effectiveStageKind(stage) === "rejected" : false;
}

/** Stops a corrupt parent chain; dispatch limits real ones to fewer. */
const MAX_ANCESTORS = 20;

/**
 * Whether the event that started this run comes from an automation that acted
 * on a score nobody approved. Splitting "score" and "reject" over two workflows
 * (one moves low scores to a stage, the other rejects whoever enters it) is
 * still a rejection by score.
 */
export async function startedByScore(
  parentRunId: string | null,
  workspaceId: string,
  database: Executor = db,
): Promise<boolean> {
  let runId = parentRunId;
  for (let depth = 0; runId && depth < MAX_ANCESTORS; depth += 1) {
    const [row] = await database
      .select({ run: workflowRuns, graph: workflowDefinitionVersions.graph })
      .from(workflowRuns)
      .leftJoin(
        workflowDefinitionVersions,
        and(
          eq(workflowDefinitionVersions.id, workflowRuns.versionId),
          eq(workflowDefinitionVersions.workspaceId, workflowRuns.workspaceId),
        ),
      )
      .where(and(eq(workflowRuns.id, runId), eq(workflowRuns.workspaceId, workspaceId)))
      .limit(1);
    if (!row) return false;
    const { run } = row;

    if (run.engineVersion !== 2) {
      const snapshot = run.definitionSnapshot as { conditions?: unknown } | null;
      const conditions = conditionsSchema.safeParse(snapshot?.conditions ?? undefined);
      if (
        isEvaluationTrigger(run.triggerEvent) ||
        (conditions.success && conditionsUseEvaluation(conditions.data))
      ) {
        return true;
      }
    } else {
      const compiled = compileGraph(row.graph);
      if (!compiled.ok) return false;
      const executions = await database
        .select({
          nodeId: workflowNodeExecutions.nodeId,
          status: workflowNodeExecutions.status,
          port: workflowNodeExecutions.resolvedPort,
        })
        .from(workflowNodeExecutions)
        .where(
          and(
            eq(workflowNodeExecutions.workspaceId, workspaceId),
            eq(workflowNodeExecutions.runId, run.id),
          ),
        );
      const outcomes: Record<string, NodeOutcome> = Object.create(null);
      for (const execution of executions) {
        if (execution.status === "succeeded") {
          outcomes[execution.nodeId] = {
            status: "succeeded",
            output: null,
            port: execution.port ?? undefined,
          };
        } else if (execution.status === "failed") {
          outcomes[execution.nodeId] = { status: "failed", code: "NODE_FAILED" };
        }
      }
      const { plan } = compiled;
      const gate = scoreGateOf({
        path: executedPath(plan, outcomes),
        nodeOf: (id) => plan.nodesById[id],
        entryNodeId: plan.entryNodeId,
      });
      if (gate === "required") return true;
      if (gate === "approved") return false;
    }
    runId = run.parentRunId;
  }
  return false;
}

/** `move_stage` steps whose configured stage, by id or name, is a rejected one. */
export async function rejectingMoveNodeIds(
  graph: WorkflowGraphV2,
  workspaceId: string,
  database: Executor = db,
): Promise<Set<string>> {
  const moves = graph.nodes.flatMap((node) => {
    if (node.type !== "action" || node.actionType !== "move_stage") return [];
    const { toStageId, toStageName } = literalInput(node);
    return [
      {
        nodeId: node.id,
        stageId: typeof toStageId === "string" ? toStageId : null,
        stageName: typeof toStageName === "string" ? toStageName.trim().toLowerCase() : null,
      },
    ];
  });
  const ids = moves.flatMap((move) => (move.stageId ? [move.stageId] : []));
  const names = moves.flatMap((move) => (move.stageName ? [move.stageName] : []));
  if (ids.length === 0 && names.length === 0) return new Set();

  // The name only finds the stage the author typed; its stored kind decides.
  const name = sql<string>`lower(trim(${jobStages.name}))`;
  const stages = await database
    .select()
    .from(jobStages)
    .where(
      and(
        eq(jobStages.workspaceId, workspaceId),
        isNull(jobStages.archivedAt),
        or(
          ids.length > 0 ? inArray(sql`${jobStages.id}::text`, ids) : undefined,
          names.length > 0 ? inArray(name, names) : undefined,
        ),
      ),
    );
  const rejected = stages.filter((stage) => effectiveStageKind(stage) === "rejected");
  const rejectedIds = new Set(rejected.map((stage) => stage.id));
  const rejectedNames = new Set(rejected.map((stage) => stage.name.trim().toLowerCase()));
  return new Set(
    moves
      .filter(
        (move) =>
          (move.stageId && rejectedIds.has(move.stageId)) ||
          (move.stageName && rejectedNames.has(move.stageName)),
      )
      .map((move) => move.nodeId),
  );
}
