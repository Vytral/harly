/** Visits every setting of a graph with the rule that says what it means. */
import type { Binding, JsonValue, WorkflowGraphV2, WorkflowNode } from "../definition/schema-v2";
import type { ConditionNode } from "../schema";
import { ACTION_RULES, FIELD_RULES, TRIGGER_FILTER_RULES, unknownRule, type Rule } from "./rules";

export type Setting = {
  nodeId: string;
  /** The input or filter key, or the condition field. */
  key: string;
  rule: Rule;
};

/** Returning `undefined` removes the setting. */
export type Visit = (value: unknown, setting: Setting) => unknown;

function walkCondition(node: ConditionNode, nodeId: string, visit: Visit): ConditionNode {
  if (node.type === "not") return { ...node, child: walkCondition(node.child, nodeId, visit) };
  if (node.type !== "leaf") {
    return { ...node, children: node.children.map((child) => walkCondition(child, nodeId, visit)) };
  }
  if (node.field.kind === "literal") return node;
  const key = `${node.field.kind}.${node.field.path}`;
  const rule = FIELD_RULES[key] ?? unknownRule(node.value);
  const value = visit(node.value, { nodeId, key, rule });
  return { ...node, value: (value === undefined ? null : value) as typeof node.value };
}

function walkBinding(binding: Binding, setting: Setting, visit: Visit): Binding | undefined {
  if (binding.kind === "literal") {
    const value = visit(binding.value, setting);
    return value === undefined ? undefined : { kind: "literal", value: value as JsonValue };
  }
  if (binding.fallback === undefined) return binding;
  const fallback = visit(binding.fallback, setting);
  const next = { ...binding };
  if (fallback === undefined) delete next.fallback;
  else next.fallback = fallback as JsonValue;
  return next;
}

function walkNode(node: WorkflowNode, visit: Visit): WorkflowNode {
  const text = (value: string | undefined, key: string) =>
    value === undefined ? {} : { [key]: visit(value, { nodeId: node.id, key, rule: "text" }) as string };
  const named = { ...node, ...text(node.name, "name"), ...text(node.description, "description") };

  if (named.type === "trigger") {
    if (!named.filter) return named;
    const filter = Object.fromEntries(
      Object.entries(named.filter).flatMap(([key, value]) => {
        const rule = Object.hasOwn(TRIGGER_FILTER_RULES, key) ? TRIGGER_FILTER_RULES[key]! : unknownRule(value);
        const next = visit(value, { nodeId: node.id, key, rule });
        return next === undefined ? [] : [[key, next]];
      }),
    );
    return { ...named, filter: filter as typeof named.filter };
  }
  if (named.type === "condition") {
    return { ...named, tree: named.tree.map((child) => walkCondition(child, node.id, visit)) };
  }
  if (named.type === "action") {
    const rules = ACTION_RULES[named.actionType];
    const input = Object.fromEntries(
      Object.entries(named.input).flatMap(([key, binding]) => {
        // A key no rule names may hold anything, so it never travels.
        const rule = Object.hasOwn(rules, key) ? rules[key]! : undefined;
        const next = rule && walkBinding(binding, { nodeId: node.id, key, rule }, visit);
        return next ? [[key, next]] : [];
      }),
    );
    return { ...named, input };
  }
  if (named.type === "approval") {
    const ids = visit(named.eligibleActorIds, {
      nodeId: node.id,
      key: "eligibleActorIds",
      rule: { ref: "member" },
    });
    return { ...named, eligibleActorIds: (ids ?? []) as string[] };
  }
  if (named.type === "wait" && named.resourceId) {
    const resourceId = walkBinding(named.resourceId, { nodeId: node.id, key: "resourceId", rule: "record" }, visit);
    return { ...named, resourceId };
  }
  return named;
}

export function walkGraph(graph: WorkflowGraphV2, visit: Visit): WorkflowGraphV2 {
  return { ...graph, nodes: graph.nodes.map((node) => walkNode(node, visit)) };
}
