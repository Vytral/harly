import "server-only";

import type { WorkspaceSearchActor } from "@/features/search/scope";

import { conditionLeaves, fieldDefinition, fieldId, isDeadField } from "../condition-fields";
import { evaluateConditions, mismatchedFilterKey, readTriggerFilterValue, type ConditionContext, type ConditionEvaluation } from "../conditions";
import type { Conditions, FieldRef } from "../schema";
import { RUN_AGAIN_KEY, THRESHOLD_KEY } from "../time/config";
import type { Clause, FilterClause, FoundValue } from "./types";
import { display, loadNames } from "./values";

export type ClauseOptions = {
  /** The viewer owes feedback: automatic scores and verdicts stay unseen. */
  hideScores: boolean;
  /** `candidate.tagLabels`, `ai.score`… changed by an earlier step of the test. */
  simulated?: ReadonlySet<string>;
};

export const readsScores = (conditions: Conditions) =>
  conditionLeaves(conditions).some((leaf) => leaf.field.kind === "ai");

function found(ref: FieldRef, ctx: ConditionContext, left: unknown, names: Map<string, string>): FoundValue {
  if (ref.kind === "literal") return { state: "value", text: display(left, names) };
  if (isDeadField(ref)) return { state: "missing_field" };
  const bucket = ref.kind === "trigger" ? ctx.trigger : ctx[ref.kind];
  if (!bucket) return { state: "no_record" };
  if (!fieldDefinition(ref) && !Object.hasOwn(bucket, ref.path)) return { state: "missing_field" };
  if (left === undefined || left === null || left === "" || (Array.isArray(left) && left.length === 0)) {
    return { state: "empty" };
  }
  return { state: "value", text: display(left, names) };
}

function view(
  node: ConditionEvaluation,
  ctx: ConditionContext,
  names: Map<string, string>,
  options: ClauseOptions,
): Clause {
  const result = node.unknown ? "unknown" : node.matched ? "yes" : "no";
  if (node.kind === "leaf") {
    const { field, op, left, right } = node.detail;
    const id = fieldId(field);
    const hidden = options.hideScores && field.kind === "ai";
    const value = hidden ? { state: "hidden" as const } : found(field, ctx, left, names);
    return {
      kind: "leaf",
      field: id,
      op,
      expected: display(right, names),
      found: options.simulated?.has(id) && !hidden ? { ...value, simulated: true } : value,
      result: hidden ? "hidden" : result,
    };
  }
  const children = node.kind === "not" ? [view(node.child, ctx, names, options)] : node.children.map((child) => view(child, ctx, names, options));
  // A group's answer would give a hidden clause away.
  const concealed = children.some((child) => child.result === "hidden");
  return node.kind === "not"
    ? { kind: "not", result: concealed ? "hidden" : result, child: children[0]! }
    : { kind: node.kind, result: concealed ? "hidden" : result, children };
}

/** Each root of the condition tree, clause by clause, as the evaluator sees it. */
export async function explainConditions(
  actor: WorkspaceSearchActor,
  conditions: Conditions,
  ctx: ConditionContext,
  options: ClauseOptions,
): Promise<{ matched: boolean; clauses: Clause[] }> {
  const { matched, evaluated } = evaluateConditions(conditions, ctx);
  const values: unknown[] = [];
  const collect = (node: ConditionEvaluation) => {
    if (node.kind === "leaf") values.push(node.detail.left, node.detail.right);
    else if (node.kind === "not") collect(node.child);
    else node.children.forEach(collect);
  };
  evaluated.forEach(collect);
  const names = await loadNames(actor, values);
  return { matched, clauses: evaluated.map((node) => view(node, ctx, names, options)) };
}

export async function explainFilter(
  actor: WorkspaceSearchActor,
  filter: Record<string, unknown> | undefined,
  payload: Record<string, unknown>,
): Promise<{ matched: boolean; clauses: FilterClause[] }> {
  const entries = Object.entries(filter ?? {}).filter(
    ([key, value]) => key !== THRESHOLD_KEY && key !== RUN_AGAIN_KEY && value !== undefined && value !== null && value !== "",
  );
  const names = await loadNames(actor, entries.flatMap(([key, value]) => [value, readTriggerFilterValue(payload, key)]));
  const clauses = entries.map(([key, expected]): FilterClause => {
    const actual = readTriggerFilterValue(payload, key);
    return {
      key,
      expected: display(expected, names),
      found: actual === undefined || actual === null || actual === "" ? { state: "empty" } : { state: "value", text: display(actual, names) },
      result: mismatchedFilterKey({ [key]: expected }, payload) === null ? "yes" : "no",
    };
  });
  return { matched: mismatchedFilterKey(filter, payload) === null, clauses };
}
