import { describe, expect, it } from "vitest";

import { compileGraph } from "./definition/compile";
import type { Binding, WorkflowGraphV2, WorkflowNode } from "./definition/schema-v2";
import { simulate } from "./runtime/simulate";
import { validateScoreRejectionRules } from "./score-rejection-policy";

const literal = (value: string): Binding => ({ kind: "literal", value });
const action = (
  id: string,
  actionType: Extract<WorkflowNode, { type: "action" }>["actionType"],
  input: Record<string, Binding> = {},
): WorkflowNode => ({ id, type: "action", actionType, toolVersion: 1, failurePolicy: "stop", input });
const trigger = (event: "application.created" | "evaluation.completed" = "application.created"): WorkflowNode => ({
  id: "trigger",
  type: "trigger",
  event,
});
const condition = (id: string, kind: "ai" | "candidate"): WorkflowNode => ({
  id,
  type: "condition",
  tree: [{ type: "not", child: { type: "leaf", field: { kind, path: "score" }, op: "gte", value: 50 } }],
});
const approval: WorkflowNode = { id: "approve", type: "approval", eligibleActorIds: ["user-1"], rule: "any" };
const reject = action("reject", "set_status", { status: literal("rejected") });

/** `"a.port>b"` edges; an End step closes every output left open. */
function graph(nodes: WorkflowNode[], edges: string[]): WorkflowGraphV2 {
  const parsed = edges.map((edge, index) => {
    const [, source, port, target] = /^(\w+)\.(\w+)>(\w+)$/.exec(edge)!;
    return { id: `e${index}`, source: source!, port: port!, target: target! };
  });
  const result: WorkflowGraphV2 = {
    schemaVersion: 2,
    entryNodeId: "trigger",
    nodes: [...nodes, { id: "end", type: "end", result: "completed" }],
    edges: parsed,
  };
  expect(compileGraph(result)).toMatchObject({ ok: true });
  return result;
}
const blocked = (input: WorkflowGraphV2) => validateScoreRejectionRules(input).map((issue) => issue.nodeId);

describe("score rejection policy", () => {
  it("requires an approval between a score condition and a rejection", () => {
    expect(
      blocked(graph([trigger(), condition("low", "ai"), reject], ["trigger.next>low", "low.true>reject", "low.false>end", "reject.success>end"])),
    ).toEqual(["reject"]);
    expect(
      blocked(
        graph(
          [trigger(), condition("low", "ai"), approval, reject],
          ["trigger.next>low", "low.true>approve", "low.false>end", "approve.approved>reject", "approve.rejected>end", "approve.expired>end", "reject.success>end"],
        ),
      ),
    ).toEqual([]);
  });

  it("does not accept an approval that expired, was refused, or came before the score", () => {
    const refused = (port: "rejected" | "expired") =>
      graph(
        [trigger(), condition("low", "ai"), approval, reject],
        ["trigger.next>low", "low.true>approve", "low.false>end", "approve.approved>end", `approve.${port}>reject`, `approve.${port === "expired" ? "rejected" : "expired"}>end`, "reject.success>end"],
      );
    expect(blocked(refused("expired"))).toEqual(["reject"]);
    expect(blocked(refused("rejected"))).toEqual(["reject"]);
    expect(
      blocked(
        graph(
          [trigger(), approval, condition("low", "ai"), reject],
          ["trigger.next>approve", "approve.approved>low", "approve.rejected>end", "approve.expired>end", "low.true>reject", "low.false>end", "reject.success>end"],
        ),
      ),
    ).toEqual(["reject"]);
  });

  it("covers erasure, a rejected stage kind and outcomes only known at runtime", () => {
    for (const node of [
      action("reject", "erase_candidate_data", { executionMode: literal("automatic") }),
      action("reject", "move_stage", { toStageKind: literal("rejected") }),
      action("reject", "set_status", { status: { kind: "trigger", path: "outcome" } }),
    ]) {
      expect(
        blocked(graph([trigger(), condition("low", "ai"), node], ["trigger.next>low", "low.true>reject", "low.false>end", "reject.success>end"])),
      ).toEqual(["reject"]);
    }
  });

  it("covers a status taken from the evaluation, directly or through another step", () => {
    const fromScore: Binding = { kind: "output", nodeId: "score", path: "recommendation" };
    expect(
      blocked(
        graph(
          [trigger(), action("score", "ai_score"), action("reject", "set_status", { status: fromScore })],
          ["trigger.next>score", "score.success>reject", "reject.success>end"],
        ),
      ),
    ).toEqual(["reject"]);
    expect(
      blocked(
        graph(
          [
            trigger(),
            action("score", "ai_score"),
            action("ask", "http_request", { body: fromScore }),
            action("reject", "set_status", { status: { kind: "output", nodeId: "ask", path: "body" } }),
          ],
          ["trigger.next>score", "score.success>ask", "ask.success>reject", "reject.success>end"],
        ),
      ),
    ).toEqual(["reject"]);
  });

  it("covers workflows started by a finished evaluation", () => {
    expect(blocked(graph([trigger("evaluation.completed"), reject], ["trigger.next>reject", "reject.success>end"]))).toEqual(["reject"]);
  });

  it("leaves rejections that do not depend on the score alone", () => {
    expect(
      blocked(graph([trigger(), condition("other", "candidate"), reject], ["trigger.next>other", "other.true>reject", "other.false>end", "reject.success>end"])),
    ).toEqual([]);
    // Scored, but only the record id is used.
    expect(
      blocked(
        graph(
          [
            trigger(),
            action("score", "ai_score"),
            action("reject", "set_status", {
              status: literal("rejected"),
              applicationId: { kind: "output", nodeId: "score", path: "applicationId" },
              rejectionNote: { kind: "output", nodeId: "score", path: "recommendation" },
            }),
          ],
          ["trigger.next>score", "score.success>reject", "reject.success>end"],
        ),
      ),
    ).toEqual([]);
    // The rejection sits on another branch than the score.
    expect(
      blocked(
        graph(
          [trigger(), condition("other", "candidate"), condition("low", "ai"), action("tag", "add_tag", { label: literal("x") }), reject],
          ["trigger.next>other", "other.true>reject", "other.false>low", "low.true>tag", "low.false>end", "tag.success>end", "reject.success>end"],
        ),
      ),
    ).toEqual([]);
  });

  it("is reported by the simulator, before an email announcing the rejection", () => {
    const result = simulate({
      graph: graph(
        [trigger(), condition("low", "ai"), action("mail", "send_email"), reject],
        ["trigger.next>low", "low.true>mail", "low.false>end", "mail.success>reject", "reject.success>end"],
      ),
      trigger: {},
      fixtures: {},
      evaluateCondition: () => true,
    });
    expect(result).toMatchObject({
      type: "finished",
      result: { status: "failed", code: "SCORE_REJECTION_NEEDS_APPROVAL" },
      snapshot: { nodeId: "mail" },
    });
  });
});
