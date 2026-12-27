/**
 * Which steps a retry on another version may take over from the failed run.
 * Pure: a step is reused only when it is the same step, and the retry is refused
 * whenever a step that already ran could run again.
 */
import type { CompiledPlan } from "../definition/compile";
import type { WorkflowNode } from "../definition/schema-v2";

export type PastStep = { nodeId: string; status: string; resolvedPort: string | null };

export type RetryPlan =
  | { ok: true; reuse: string[] }
  | { ok: false; reason: "changedBefore" | "noFailedStep" };

/** Key order does not make two steps differ. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );

const sameNode = (before: CompiledPlan, after: CompiledPlan, id: string) =>
  Boolean(before.nodesById[id]) && canonical(before.nodesById[id]) === canonical(after.nodesById[id]);

function reachable(plan: CompiledPlan, from: string): string[] {
  const seen = new Set<string>();
  const queue = Object.values(plan.ports[from] ?? {});
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...Object.values(plan.ports[id] ?? {}));
  }
  return [...seen];
}

/** An approval stands only for what it was given for: everything after it unchanged. */
function approvalStillCovers(before: CompiledPlan, after: CompiledPlan, id: string): boolean {
  return [id, ...reachable(after, id)].every(
    (nodeId) => sameNode(before, after, nodeId) && canonical(before.ports[nodeId]) === canonical(after.ports[nodeId]),
  );
}

function portTaken(node: WorkflowNode, step: PastStep): string | null {
  if (step.status === "succeeded") return step.resolvedPort ?? "success";
  if (step.status !== "failed" || node.type !== "action") return null;
  if (node.failurePolicy === "continue") return "success";
  return node.failurePolicy === "route_error" ? "error" : null;
}

export function planRetry(input: {
  before: CompiledPlan;
  after: CompiledPlan;
  /** Where the run stopped. */
  target: string | null;
  steps: PastStep[];
}): RetryPlan {
  const { before, after, target } = input;
  if (!target) return { ok: false, reason: "noFailedStep" };
  const wanted = after.nodesById[target];
  const stopped = before.nodesById[target];
  const changed = { ok: false, reason: "changedBefore" } as const;
  if (!wanted || !stopped || wanted.type !== stopped.type) return changed;
  if (wanted.type === "action" && stopped.type === "action" && wanted.actionType !== stopped.actionType) return changed;

  const steps = new Map(input.steps.map((step) => [step.nodeId, step]));
  const path: string[] = [];
  const seen = new Set<string>();
  let cursor = after.entryNodeId;
  while (cursor !== target) {
    const node = after.nodesById[cursor];
    if (!node || seen.has(cursor)) return changed;
    seen.add(cursor);
    let port = "next";
    if (node.type !== "trigger") {
      const step = steps.get(cursor);
      if (!step || !sameNode(before, after, cursor)) return changed;
      const taken = portTaken(node, step);
      if (!taken) return changed;
      port = taken;
      path.push(cursor);
    }
    const next = after.ports[cursor]?.[port];
    if (!next) return changed;
    cursor = next;
  }

  // Something that happened and is not on the way there could happen twice.
  const reused = new Set(path);
  const repeated = input.steps.some(
    (step) => step.status === "succeeded" && before.nodesById[step.nodeId]?.type === "action" && !reused.has(step.nodeId),
  );
  if (repeated) return changed;

  return {
    ok: true,
    reuse: path.filter(
      (id) => after.nodesById[id]?.type !== "approval" || approvalStillCovers(before, after, id),
    ),
  };
}
