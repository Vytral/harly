import type { Binding, WorkflowGraphV2, WorkflowNode } from "./definition/schema-v2";
import type { Conditions } from "./schema";
import { CATALOG } from "./catalog/generated/client";

/**
 * An automation never rejects an applicant from an evaluation score or
 * recommendation without a person's approval.
 *
 * Score-dependent means the path took a branch on evaluation data, or the step
 * takes its status, destination or target from it. Only an approval that a
 * person approved, after the score was used, clears it. Rejecting covers the
 * rejected status, a move to a stage of kind `rejected`, and erasing the
 * candidate. Both engines enforce this at runtime (`score-rejection-guard.ts`),
 * so old and imported definitions are covered; publishing reports it earlier.
 *
 * Pure, so publish validation, the runtimes and the simulator share one rule.
 */

type ActionNode = Extract<WorkflowNode, { type: "action" }>;

export const SCORE_REJECTION_BLOCKED = "SCORE_REJECTION_NEEDS_APPROVAL";
export const SCORE_REJECTION_MESSAGE =
  "An automation cannot reject an applicant or erase their data based on an evaluation score or recommendation without a person's approval. Add an approval step between the score and this action.";

const EVALUATION_EVENT = "evaluation.completed";
const EVALUATION_ACTIONS = new Set<string>(["ai_score", "ai_decide", "ai_summarize"]);
/** Outputs of an evaluation step that say which record it was, not how it scored. */
const IDENTITY_OUTPUTS = new Set(["applicationId", "candidateId", "evaluationId"]);
/** Inputs that decide whether, where or who; a note or email body does not. */
const DECISION_INPUTS = new Set([
  "status",
  "toStageId",
  "toStageKind",
  "toStageName",
  "applicationId",
  "candidateId",
]);

/** Whether conditions read evaluation data, directly or from the trigger event. */
export function conditionsUseEvaluation(conditions: Conditions): boolean {
  return conditions.some(function visit(node: Conditions[number]): boolean {
    if (node.type === "leaf") {
      return (
        node.field.kind === "ai" ||
        (node.field.kind === "trigger" && isEvaluationPath(node.field.path))
      );
    }
    return node.type === "not" ? visit(node.child) : node.children.some(visit);
  });
}

/** The event only exists because an evaluation finished. */
export function isEvaluationTrigger(event: string): boolean {
  return event === EVALUATION_EVENT;
}

function isEvaluationPath(path: string): boolean {
  return path.split(".")[0] === "evaluation";
}

/** Steps whose evaluation result reaches this binding, through other steps too. */
function evaluationSources(
  binding: Binding,
  nodeOf: (id: string) => WorkflowNode | undefined,
  entryNodeId: string,
  seen: ReadonlySet<string> = new Set(),
): string[] {
  if (binding.kind === "literal") return [];
  if (binding.kind === "trigger") return isEvaluationPath(binding.path) ? [entryNodeId] : [];
  const producer = nodeOf(binding.nodeId);
  if (producer?.type !== "action" || seen.has(producer.id)) return [];
  if (EVALUATION_ACTIONS.has(producer.actionType)) {
    return IDENTITY_OUTPUTS.has(binding.path) ? [] : [producer.id];
  }
  const visited = new Set([...seen, producer.id]);
  return Object.values(producer.input).flatMap((input) =>
    evaluationSources(input, nodeOf, entryNodeId, visited),
  );
}

function decisionSources(
  node: ActionNode,
  nodeOf: (id: string) => WorkflowNode | undefined,
  entryNodeId: string,
): string[] {
  return Object.entries(node.input)
    .filter(([field]) => DECISION_INPUTS.has(field))
    .flatMap(([, binding]) => evaluationSources(binding, nodeOf, entryNodeId));
}

function startsScorePath(node: WorkflowNode): boolean {
  return (
    (node.type === "condition" && conditionsUseEvaluation(node.tree)) ||
    (node.type === "trigger" && isEvaluationTrigger(node.event))
  );
}

/** `move_stage` by id or name also rejects when the stage's kind says so: that needs the database. */
export function isStaticRejection(actionType: string, input: Record<string, unknown>): boolean {
  const rejects = CATALOG.actions.find((entry) => entry.type === actionType)?.rejects;
  if (!rejects) return false;
  return rejects === true || input[rejects.input] === rejects.equals;
}

export function literalInput(node: ActionNode): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(node.input).flatMap(([field, binding]) =>
      binding.kind === "literal" ? [[field, binding.value]] : [],
    ),
  );
}

/** The destination or status is only known when the step runs. */
function hasDynamicOutcome(node: ActionNode): boolean {
  const outcomeFields =
    node.actionType === "set_status"
      ? ["status"]
      : node.actionType === "move_stage"
        ? ["toStageId", "toStageKind", "toStageName"]
        : [];
  return outcomeFields.some((field) => node.input[field] && node.input[field].kind !== "literal");
}

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

/**
 * Where the executed path stands when it reaches a step:
 * - `required`: it depends on a score nobody approved acting on;
 * - `approved`: a person approved, and no score was used since;
 * - `clear`: neither. The event that started the run may still come from a run
 *   that depended on a score.
 */
export type ScoreGate = "required" | "approved" | "clear";

export function scoreGateOf(input: {
  /** Steps already executed, in order, with the output each one took. */
  path: ReadonlyArray<{ node: WorkflowNode; port: string }>;
  /** The step about to run. Omit to ask about the path alone. */
  node?: WorkflowNode;
  nodeOf: (id: string) => WorkflowNode | undefined;
  entryNodeId: string;
}): ScoreGate {
  let lastApproval = -1;
  input.path.forEach((step, index) => {
    if (step.node.type === "approval" && step.port === "approved") lastApproval = index;
  });
  const since = input.path.slice(lastApproval + 1).map((step) => step.node);
  if (since.some(startsScorePath)) return "required";
  if (input.node?.type === "action") {
    const ids = new Set(since.map((node) => node.id));
    const sources = decisionSources(input.node, input.nodeOf, input.entryNodeId);
    if (sources.some((id) => ids.has(id))) return "required";
  }
  return lastApproval >= 0 ? "approved" : "clear";
}

/**
 * The actions that always follow this one, up to the next branch or approval.
 * A rejection among them already decides this step: a rejection email must not
 * go out when the rejection after it is going to be blocked.
 */
export function actionsCertainToFollow(
  node: WorkflowNode,
  nextOf: (id: string, port: string) => WorkflowNode | undefined,
): ActionNode[] {
  const actions: ActionNode[] = [];
  const seen = new Set([node.id]);
  let next = nextOf(node.id, "success");
  while (next && !seen.has(next.id) && (next.type === "action" || next.type === "delay")) {
    seen.add(next.id);
    if (next.type === "action") actions.push(next);
    next = nextOf(next.id, next.type === "action" ? "success" : "elapsed");
  }
  return actions;
}

// ---------------------------------------------------------------------------
// Publish validation
// ---------------------------------------------------------------------------

/** Every step reachable from `startId` without a person approving on the way. */
function reachableWithoutApproval(graph: WorkflowGraphV2, startId: string): Set<string> {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();
  const stack = [startId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    for (const edge of graph.edges) {
      if (edge.source !== id || seen.has(edge.target)) continue;
      if (byId.get(id)?.type === "approval" && edge.port === "approved") continue;
      seen.add(edge.target);
      stack.push(edge.target);
    }
  }
  return seen;
}

export type ScoreRejectionIssue = {
  nodeId: string;
  fieldPath: string;
  message: string;
  code: "scoreRejectionApprovalRequired";
};

export function validateScoreRejectionRules(
  graph: WorkflowGraphV2,
  /** `move_stage` steps whose id or name points at a rejected stage. */
  rejectingMoveNodeIds: ReadonlySet<string> = new Set(),
): ScoreRejectionIssue[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const reachable = new Map<string, Set<string>>();
  const reaches = (from: string, to: string) => {
    let ids = reachable.get(from);
    if (!ids) reachable.set(from, (ids = reachableWithoutApproval(graph, from)));
    return ids.has(to);
  };
  const scoreSteps = graph.nodes.filter(startsScorePath).map((node) => node.id);

  return graph.nodes.flatMap((node): ScoreRejectionIssue[] => {
    if (node.type !== "action") return [];
    const mayReject =
      isStaticRejection(node.actionType, literalInput(node)) ||
      rejectingMoveNodeIds.has(node.id) ||
      hasDynamicOutcome(node);
    if (!mayReject) return [];
    const sources = [
      ...scoreSteps,
      ...decisionSources(node, (id) => byId.get(id), graph.entryNodeId),
    ];
    if (!sources.some((id) => reaches(id, node.id))) return [];
    return [
      {
        nodeId: node.id,
        fieldPath: "actionType",
        message: SCORE_REJECTION_MESSAGE,
        code: "scoreRejectionApprovalRequired",
      },
    ];
  });
}
