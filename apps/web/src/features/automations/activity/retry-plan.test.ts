import { describe, expect, it } from "vitest";

import { compileValidGraph } from "../definition/compile";
import type { WorkflowGraphV2, WorkflowNode } from "../definition/schema-v2";
import { runProblem, uncertainCheck } from "./problems";
import { planRetry, type PastStep } from "./retry-plan";

const node = (id: string, label = id, extra: Partial<Extract<WorkflowNode, { type: "action" }>> = {}): WorkflowNode => ({
  id,
  type: "action",
  actionType: "add_tag",
  toolVersion: 1,
  failurePolicy: "stop",
  input: { label: { kind: "literal", value: label } },
  ...extra,
});

function plan(nodes: WorkflowNode[], edges: [string, string, string][]) {
  const graph: WorkflowGraphV2 = {
    schemaVersion: 2,
    entryNodeId: "trigger",
    nodes: [{ id: "trigger", type: "trigger", event: "application.created", filter: {} }, ...nodes],
    edges: edges.map(([source, port, target]) => ({ id: `${source}-${port}-${target}`, source, port, target })),
  };
  return compileValidGraph(graph);
}

const line = (...nodes: WorkflowNode[]) =>
  plan(
    nodes,
    ["trigger", ...nodes.map((item) => item.id)].slice(0, -1).map((source, index) => [
      source,
      index === 0 ? "next" : nodes[index - 1]!.type === "approval" ? "approved" : "success",
      nodes[index]!.id,
    ]),
  );

const done = (nodeId: string, resolvedPort: string | null = "success"): PastStep => ({ nodeId, status: "succeeded", resolvedPort });
const failed = (nodeId: string): PastStep => ({ nodeId, status: "failed", resolvedPort: null });

describe("planRetry", () => {
  const before = line(node("a"), node("b"), node("c"));

  it("reuses the unchanged steps before the failed one, whatever changed from it on", () => {
    const after = line(node("a"), node("b"), node("c", "fixed"), node("d"));
    expect(planRetry({ before, after, target: "c", steps: [done("a"), done("b"), failed("c")] })).toEqual({
      ok: true,
      reuse: ["a", "b"],
    });
  });

  it.each([
    ["an earlier step was edited", line(node("a", "edited"), node("b"), node("c"))],
    ["a step was inserted before", line(node("a"), node("x"), node("b"), node("c"))],
    ["a step that ran was removed", line(node("a"), node("c"))],
    ["a step that ran now comes after", line(node("a"), node("c"), node("b"))],
    ["the failed step is gone", line(node("a"), node("b"))],
    ["the failed step does something else", line(node("a"), node("b"), node("c", "c", { actionType: "remove_tag" }))],
  ])("refuses when %s", (_, after) => {
    expect(planRetry({ before, after, target: "c", steps: [done("a"), done("b"), failed("c")] })).toEqual({
      ok: false,
      reason: "changedBefore",
    });
  });

  it("follows the branch the run took", () => {
    const condition: WorkflowNode = { id: "if", type: "condition", tree: [] };
    const graph = (yes: string, no: string) =>
      plan(
        [condition, node("yes"), node("no")],
        [["trigger", "next", "if"], ["if", "true", yes], ["if", "false", no]],
      );
    const steps = [done("if", "true"), failed("yes")];
    expect(planRetry({ before: graph("yes", "no"), after: graph("yes", "no"), target: "yes", steps })).toEqual({
      ok: true,
      reuse: ["if"],
    });
    // The same condition, wired the other way round.
    expect(planRetry({ before: graph("yes", "no"), after: graph("no", "yes"), target: "yes", steps }).ok).toBe(false);
  });

  it("keeps an approval only while everything it covered is unchanged", () => {
    const approval: WorkflowNode = { id: "ok", type: "approval", eligibleActorIds: ["u"], rule: "any" };
    const graph = (label: string) => line(approval, node("send"), node("last", label));
    const steps = [done("ok", "approved"), done("send"), failed("last")];
    expect(planRetry({ before: graph("x"), after: graph("x"), target: "last", steps })).toEqual({ ok: true, reuse: ["ok", "send"] });
    expect(planRetry({ before: graph("x"), after: graph("y"), target: "last", steps })).toEqual({ ok: true, reuse: ["send"] });
  });

  it("has nothing to continue from without a step", () => {
    expect(planRetry({ before, after: before, target: null, steps: [] })).toEqual({ ok: false, reason: "noFailedStep" });
  });
});

describe("run problems", () => {
  it("explains by code, then category, and never guesses an unknown outcome", () => {
    expect(runProblem({ code: "ACTOR_NOT_AUTHORIZED" })).toBe("notAuthorized");
    expect(runProblem({ code: "ACTION_FAILED", category: "provider" })).toBe("provider");
    expect(runProblem({ code: "ACTION_FAILED", usesIntegration: true })).toBe("integration");
    expect(runProblem({ code: "ACTION_FAILED" })).toBe("other");
    expect(runProblem({ code: "PROVIDER_TIMEOUT", uncertain: true })).toBe("unknownOutcome");
    expect(uncertainCheck("send_email")).toBe("email");
    expect(uncertainCheck("http_request")).toBe("request");
  });
});
