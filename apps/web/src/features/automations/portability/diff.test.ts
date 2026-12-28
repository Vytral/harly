import { describe, expect, it } from "vitest";

import type { WorkflowGraphV2, WorkflowNode } from "../definition/schema-v2";
import { diffVersionsOf, type DiffSide } from "./diff";

const note = (id: string, body: string): WorkflowNode => ({
  id,
  type: "action",
  actionType: "add_note",
  toolVersion: 1,
  failurePolicy: "stop",
  input: { body: { kind: "literal", value: body } },
});

/** A straight line through the given steps. */
function side(steps: WorkflowNode[], positions: Record<string, { x: number; y: number }> = {}): DiffSide {
  const nodes: WorkflowNode[] = [{ id: "trigger", type: "trigger", event: "application.created" }, ...steps];
  const graph: WorkflowGraphV2 = {
    schemaVersion: 2,
    entryNodeId: "trigger",
    nodes,
    edges: nodes.slice(1).map((node, index) => ({
      id: `e${index}`,
      source: nodes[index]!.id,
      port: index === 0 ? "next" : "success",
      target: node.id,
    })),
  };
  return {
    graph,
    named: graph,
    layout: { positions, collapsedNodeIds: [] },
    settings: {
      name: "A",
      description: null,
      maxRunsPerMinute: 60,
      maxExternalActionsPerMinute: 30,
      circuitBreakerThreshold: 5,
      circuitBreakerCooldownSeconds: 300,
    },
  };
}

const ids = (nodes: WorkflowNode[]) => nodes.map((node) => node.id);
const moved = (diff: ReturnType<typeof diffVersionsOf>) => diff.moved.map((entry) => entry.step.id);

describe("comparing two versions", () => {
  const [a, b, c] = [note("a", "one"), note("b", "two"), note("c", "three")];

  it("reports an added step without calling the next one moved", () => {
    const diff = diffVersionsOf(side([a, c]), side([a, b, c]), false);
    expect([ids(diff.added), ids(diff.removed), moved(diff), diff.changed]).toEqual([["b"], [], [], []]);
  });

  it("reports a removed step and a changed field", () => {
    const diff = diffVersionsOf(side([a, b, c]), side([a, note("c", "3")]), false);
    expect(ids(diff.removed)).toEqual(["b"]);
    expect(diff.changed.map((entry) => entry.fields)).toEqual([
      [{ key: "input.body", before: { kind: "value", value: "three" }, after: { kind: "value", value: "3" } }],
    ]);
  });

  it("reports a reordered step as moved", () => {
    expect(moved(diffVersionsOf(side([a, b, c]), side([a, c, b]), false)).sort()).toEqual(["b", "c"]);
  });

  it("keeps a change of position apart", () => {
    const diff = diffVersionsOf(side([a], { a: { x: 0, y: 0 } }), side([a], { a: { x: 9, y: 0 } }), false);
    expect([ids(diff.layout), diff.changed, moved(diff), diff.settings]).toEqual([["a"], [], [], []]);
  });
});
