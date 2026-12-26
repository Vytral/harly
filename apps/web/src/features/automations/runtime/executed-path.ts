import type { CompiledPlan } from "../definition/compile";
import type { WorkflowNode } from "../definition/schema-v2";
import type { NodeOutcome } from "./advance";

/** The output a finished step continued on, or null when the run stopped there. */
export function takenPort(node: WorkflowNode, outcome: NodeOutcome | undefined): string | null {
  if (node.type === "trigger") return "next";
  if (!outcome || outcome.status === "uncertain") return null;
  if (outcome.status === "failed") {
    if (node.type !== "action" || node.failurePolicy === "stop") return null;
    return node.failurePolicy === "route_error" ? "error" : "success";
  }
  return outcome.port ?? (node.type === "action" ? "success" : null);
}

/**
 * The steps a run went through, in order, with the output each one took. Stops
 * before `untilNodeId`, or at the first step that has not finished.
 */
export function executedPath(
  plan: CompiledPlan,
  outcomes: Record<string, NodeOutcome>,
  untilNodeId?: string,
): Array<{ node: WorkflowNode; port: string }> {
  const path: Array<{ node: WorkflowNode; port: string }> = [];
  let id: string | undefined = plan.entryNodeId;
  // Published graphs are acyclic, so a path never exceeds the number of steps.
  while (id && id !== untilNodeId && path.length <= plan.topoOrder.length) {
    const node: WorkflowNode | undefined = plan.nodesById[id];
    if (!node) break;
    const port = takenPort(node, Object.hasOwn(outcomes, id) ? outcomes[id] : undefined);
    if (!port) break;
    path.push({ node, port });
    id = plan.ports[id]?.[port];
  }
  return path;
}
