import { describe, expect, it, vi } from "vitest";

vi.mock("@harly/db", () => ({ db: {} }));

import { evaluateConditions, type ConditionContext } from "./conditions";
import {
  CONDITION_FIELD_GUIDE,
  deadLeaves,
  fieldDefinition,
  fieldRef,
  isDeadField,
  operatorsForField,
  replaceDeadLeaf,
  replaceUnsuppliedLeaf,
  unsuppliedReason,
} from "./condition-fields";
import { CATALOG } from "./catalog/generated/client";
import type { WorkflowGraphV2 } from "./definition/schema-v2";
import { validateConditionFields } from "./publish-validation";
import { OPERATORS, type ConditionNode, type LeafCondition, type Operator } from "./schema";
import { WORKFLOW_TEMPLATES } from "./__fixtures__/starter-templates";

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
    // Text fields no longer offer `includes`, which only a list can answer.
    expect(operatorsForField({ kind: "candidate", path: "location" })).not.toContain("includes");
    expect(operatorsForField({ kind: "candidate", path: "custom" })).toBeNull();
  });
});

describe("missing values", () => {
  const not = (child: ConditionNode): ConditionNode => ({ type: "not", child });
  const absent: ConditionContext = {
    workspaceId: "ws",
    candidate: null,
    application: {},
    job: null,
    ai: { score: null, scoreStatus: "insufficient_evidence" },
    trigger: {},
  };
  const matched = (tree: ConditionNode) => evaluateConditions([tree], absent).matched;

  it("never turns an unknown new value into a match, also under exclude", () => {
    for (const node of [
      leaf("application.daysInStage", "gte", 5),
      leaf("application.daysInStage", "lt", 5),
      leaf("application.hasUpcomingInterview", "eq", false),
      leaf("application.appliedAt", "before_now_by", "7d"),
      leaf("application.appliedAt", "within_last", "7d"),
    ]) {
      expect(matched(node)).toBe(false);
      expect(matched(not(node))).toBe(false);
      expect(matched(not(not(node)))).toBe(false);
      expect(matched(not({ type: "and", children: [node, leaf("ai.scoreStatus", "is_set", null)] }))).toBe(false);
      expect(matched(not({ type: "or", children: [node] }))).toBe(false);
    }
  });

  it("still answers a group that a known value decides", () => {
    const unknown = leaf("application.daysInStage", "gte", 5);
    const no = leaf("ai.scoreStatus", "eq", "scored");
    const yes = leaf("ai.scoreStatus", "eq", "insufficient_evidence");
    expect(matched({ type: "or", children: [unknown, yes] })).toBe(true);
    expect(matched(not({ type: "and", children: [unknown, no] }))).toBe(true);
    expect(matched(leaf("application.daysInStage", "is_empty", null))).toBe(true);
  });

  it("keeps the published two-valued result for older fields", () => {
    expect(matched(leaf("ai.score", "lt", 50))).toBe(false);
    expect(matched(not(leaf("ai.score", "gte", 50)))).toBe(true);
  });

  it("measures relative dates from the run's clock", () => {
    const at = (appliedAt: unknown, op: Operator, value: string) =>
      evaluateConditions([leaf("application.appliedAt", op, value)], {
        ...absent,
        now: new Date("2026-03-10T00:00:00Z"),
        application: { appliedAt },
      }).matched;
    const twoDaysAgo = new Date("2026-03-08T00:00:00Z");
    expect(at(twoDaysAgo, "within_last", "3d")).toBe(true);
    expect(at(twoDaysAgo, "within_last", "24h")).toBe(false);
    expect(at(twoDaysAgo, "before_now_by", "1d")).toBe(true);
    expect(at(twoDaysAgo.toISOString(), "before_now_by", "48h")).toBe(true);
    expect(at(twoDaysAgo, "before_now_by", "3d")).toBe(false);
    expect(at(new Date("2026-03-11T00:00:00Z"), "within_last", "3d")).toBe(false);
    for (const bad of ["", "3", "0d", "-1d", "3w", "99999d"]) {
      expect(at(twoDaysAgo, "within_last", bad)).toBe(false);
      expect(at(twoDaysAgo, "before_now_by", bad)).toBe(false);
    }
  });

  it("asks for a value and an operator that the new fields can answer", () => {
    expect(codes([leaf("application.daysInStage", "gte", "")])).toEqual(["conditionValueMissing"]);
    expect(codes([leaf("ai.score", "gte", "")])).toEqual(["conditionValueMissing"]);
    expect(codes([leaf("application.appliedAt", "within_last", "soon")])).toEqual(["conditionValueMissing"]);
    expect(codes([leaf("application.hasUpcomingInterview", "eq", "false")])).toEqual(["conditionValueMissing"]);
    expect(codes([leaf("application.daysInStage", "contains", "1")])).toEqual(["conditionOperatorUnsupported"]);
    expect(codes([leaf("candidate.location", "within_last", "3d")])).toEqual(["conditionOperatorUnsupported"]);
    expect(codes([leaf("application.appliedAt", "within_last", "3d"), leaf("application.ownerId", "is_empty", null)])).toEqual([]);
  });
});

describe("conditions a trigger can never match", () => {
  const reason = (id: string, trigger: string) => unsuppliedReason(fieldRef(id), trigger);

  it("names the record or the event value that is missing", () => {
    expect(reason("application.stageKind", "candidate.created")).toBe("application");
    expect(reason("job.title", "candidate.created")).toBe("job");
    expect(reason("candidate.location", "job.published")).toBe("candidate");
    expect(reason("candidate.location", "task.completed")).toBe("candidate");
    expect(reason("ai.score", "webhook.received")).toBe("application");
    expect(reason("trigger.jobId", "application.created")).toBe("payload");
    expect(reason("trigger.toStageKind", "application.rejected")).toBe("payload");
  });

  it("stays quiet when some events of the trigger can match", () => {
    expect(reason("job.title", "candidate.referred")).toBeNull();
    expect(reason("application.stageKind", "scorecard.submitted")).toBeNull();
    expect(reason("candidate.location", "task.created")).toBeNull();
    expect(reason("job.title", "application.created")).toBeNull();
    expect(reason("trigger.jobId", "application.owner_changed")).toBeNull();
    expect(reason("candidate.custom", "job.published")).toBeNull();
  });

  it("agrees with the payload every application event is built with", async () => {
    const { buildApplicationEventPayload } = await import("../applications/application-events");
    const now = new Date();
    const payload = buildApplicationEventPayload({
      id: "a", candidateId: "c", jobId: "j", createdAt: now, updatedAt: now, appliedAt: now,
    } as never);
    for (const key of ["jobId", "candidateId", "applicationId"]) {
      expect(payload).not.toHaveProperty(key);
      expect(reason(`trigger.${key}`, "application.created")).toBe("payload");
    }
  });

  it("offers a replacement only when the trigger can answer it", () => {
    const at = (node: LeafCondition) => replaceUnsuppliedLeaf(node, "application.created");
    expect(at(leaf("trigger.jobId", "eq", "job-1"))).toEqual(leaf("application.jobId", "eq", "job-1"));
    expect(at(leaf("trigger.toStageName", "eq", "Offer"))).toEqual(leaf("application.stageKind", "eq", ""));
    expect(replaceUnsuppliedLeaf(leaf("trigger.jobId", "eq", "job-1"), "job.published")).toBeNull();
    expect(replaceUnsuppliedLeaf(leaf("ai.score", "gt", 1), "candidate.created")).toBeNull();
  });
});

describe("condition field entries", () => {
  it("name real triggers and replacements, and give an example that works", () => {
    const events = CATALOG.triggers.map((entry) => entry.id as string);
    for (const entry of CATALOG.fields.filter((field) => !field.bindOnly)) {
      const id = `${entry.kind}.${entry.path}`;
      expect(entry.operators, id).toContain(entry.example.op);
      for (const trigger of entry.triggers ?? []) expect(events, id).toContain(trigger);
      if (entry.instead) expect(fieldDefinition(fieldRef(entry.instead)), id).toBeDefined();
      expect(entry.triggers !== undefined, id).toBe(entry.kind === "trigger");
      expect(entry.requires !== undefined, id).toBe(entry.kind !== "trigger");
    }
  });
});
