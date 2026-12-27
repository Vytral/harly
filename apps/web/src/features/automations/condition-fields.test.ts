import { describe, expect, it, vi } from "vitest";

vi.mock("@harly/db", () => ({ db: {} }));

import { evaluateConditions, type ConditionContext } from "./conditions";
import {
  CONDITION_FIELD_GUIDE,
  deadLeaves,
  isDeadField,
  operatorsForField,
  replaceDeadLeaf,
} from "./condition-fields";
import type { WorkflowGraphV2 } from "./definition/schema-v2";
import { validateConditionFields } from "./publish-validation";
import { OPERATORS, type ConditionNode, type LeafCondition, type Operator } from "./schema";
import { WORKFLOW_TEMPLATES } from "./builder/templates";

const leaf = (id: string, op: Operator, value: LeafCondition["value"]): LeafCondition => {
  const dot = id.indexOf(".");
  return {
    type: "leaf",
    field: { kind: id.slice(0, dot), path: id.slice(dot + 1) } as LeafCondition["field"],
    op,
    value,
  };
};

const graph = (tree: ConditionNode[]) =>
  ({ nodes: [{ id: "check", type: "condition", tree }], edges: [] }) as unknown as WorkflowGraphV2;

const codes = (tree: ConditionNode[], live?: ConditionNode[]) =>
  validateConditionFields(graph(tree), live && graph(live)).map((issue) => issue.code);

// What a run loads for an application that has a stage, a tag, a source and a level.
const context: ConditionContext = {
  workspaceId: "ws",
  candidate: { tagLabels: ["VIP"] },
  application: { stageKind: "interview", currentStageId: "stage-1", source: "LinkedIn" },
  job: { experienceLevel: "Junior" },
  ai: { score: 85 },
  trigger: { interview: { id: "i-1" } },
};

const DEAD = [
  "application.stage",
  "candidate.tags",
  "candidate.source",
  "job.seniority",
  "ai.tags",
  "trigger.interview.id",
];

describe("fields published workflows may still carry", () => {
  it.each(DEAD)("%s evaluates as a missing field, as in 0.6.4", (id) => {
    for (const op of OPERATORS) {
      for (const value of ["", "VIP", "Interview", ["VIP"], 1, null]) {
        const result = evaluateConditions([leaf(id, op, value)], context);
        expect(result.matched, `${op} ${JSON.stringify(value)}`).toBe(op === "is_empty");
      }
    }
  });

  it("keeps the 0.6.4 result inside NOT and OR groups", () => {
    const dead = leaf("candidate.tags", "includes", "VIP");
    expect(evaluateConditions([{ type: "not", child: dead }], context).matched).toBe(true);
    expect(
      evaluateConditions(
        [{ type: "or", children: [dead, leaf("ai.score", "gt", 50)] }],
        context,
      ).matched,
    ).toBe(true);
    expect(
      evaluateConditions(
        [{ type: "or", children: [dead, leaf("ai.score", "gt", 90)] }],
        context,
      ).matched,
    ).toBe(false);
  });

  it("never offers one to AI clients or in a starter template", () => {
    for (const { field } of CONDITION_FIELD_GUIDE) {
      const dot = field.indexOf(".");
      expect(
        isDeadField({ kind: field.slice(0, dot), path: field.slice(dot + 1) } as never),
      ).toBe(false);
    }
    for (const template of WORKFLOW_TEMPLATES) {
      expect(deadLeaves((template.build().conditions ?? []) as ConditionNode[])).toEqual([]);
    }
  });
});

describe("replaceDeadLeaf", () => {
  const replaced = (node: LeafCondition) =>
    replaceDeadLeaf(node, { sources: ["LinkedIn"], experienceLevels: ["Junior"] });

  it("never carries a stage name over", () => {
    expect(replaced(leaf("application.stage", "eq", "Interview"))).toEqual(
      leaf("application.stageKind", "eq", ""),
    );
    expect(replaced(leaf("application.stage", "not_in", ["Interview"]))).toEqual(
      leaf("application.stageKind", "not_in", []),
    );
    expect(replaced(leaf("application.stage", "is_set", null))).toEqual(
      leaf("application.currentStageId", "is_set", null),
    );
  });

  it("keeps tag labels and translates equality to membership", () => {
    expect(replaced(leaf("candidate.tags", "eq", "VIP"))).toEqual(
      leaf("candidate.tagLabels", "includes", "VIP"),
    );
    expect(replaced(leaf("candidate.tags", "ne", "VIP"))).toEqual({
      type: "not",
      child: leaf("candidate.tagLabels", "includes", "VIP"),
    });
    expect(replaced(leaf("candidate.tags", "contains", "VI"))).toEqual(
      leaf("candidate.tagLabels", "includes", ""),
    );
  });

  it("keeps a source or level only when the workspace really has it", () => {
    expect(replaced(leaf("candidate.source", "eq", "linkedin"))).toEqual(
      leaf("application.source", "eq", "linkedin"),
    );
    expect(replaced(leaf("candidate.source", "ne", "Agency"))).toEqual(
      leaf("application.source", "ne", ""),
    );
    expect(replaced(leaf("job.seniority", "in", ["junior", "staff"]))).toEqual(
      leaf("job.experienceLevel", "in", []),
    );
    expect(replaced(leaf("job.seniority", "eq", "junior"))).toEqual(
      leaf("job.experienceLevel", "eq", "junior"),
    );
  });

  it("offers nothing when no field holds the information", () => {
    expect(replaced(leaf("ai.tags", "includes", "x"))).toBeNull();
    expect(replaced(leaf("trigger.interview.id", "is_set", null))).toBeNull();
  });

  it("produces conditions that work", () => {
    for (const node of [
      leaf("candidate.tags", "includes", "vip"),
      leaf("candidate.source", "eq", "LinkedIn"),
      leaf("job.seniority", "eq", "junior"),
      leaf("application.stage", "is_set", null),
    ]) {
      expect(evaluateConditions([replaced(node)!], context).matched).toBe(true);
    }
  });
});

describe("validateConditionFields", () => {
  const dead = leaf("candidate.tags", "includes", "VIP");

  it("refuses a dead field, also inside groups", () => {
    expect(codes([{ type: "not", child: dead }])).toEqual(["conditionFieldReplaced"]);
    expect(codes([leaf("ai.tags", "is_set", null)])).toEqual(["conditionFieldUnknown"]);
  });

  it("lets through a clause that is already live, but not a changed one", () => {
    expect(codes([dead], [dead])).toEqual([]);
    expect(codes([leaf("candidate.tags", "includes", "other")], [dead])).toEqual([
      "conditionFieldReplaced",
    ]);
  });

  it("refuses an empty picked value and operators a tag list cannot answer", () => {
    expect(codes([leaf("application.stageKind", "ne", "")])).toEqual(["conditionValueMissing"]);
    expect(codes([leaf("candidate.tagLabels", "match_any", [])])).toEqual(["conditionValueMissing"]);
    expect(codes([leaf("candidate.tagLabels", "ne", "VIP")])).toEqual([
      "conditionOperatorUnsupported",
    ]);
    expect(codes([leaf("application.stageKind", "is_set", null)])).toEqual([]);
    expect(codes([leaf("candidate.location", "eq", "")])).toEqual([]);
  });

  it("limits tag and stage operators in the builder", () => {
    expect(operatorsForField({ kind: "candidate", path: "tagLabels" })).not.toContain("eq");
    expect(operatorsForField({ kind: "application", path: "stageKind" })).not.toContain("contains");
    expect(operatorsForField({ kind: "candidate", path: "location" })).toBeNull();
  });
});
