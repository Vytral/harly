import { describe, expect, it, vi } from "vitest";

import type { WorkspaceSearchActor } from "@/features/search/scope";

vi.mock("@harly/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@harly/db")>()), db: {} }));
vi.mock("./values", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./values")>()),
  loadNames: vi.fn(async () => new Map([["stage-1", "Interview"]])),
}));

import { CATALOG } from "../catalog/generated/client";
import type { ConditionContext } from "../conditions";
import type { Conditions } from "../schema";
import { withoutScores } from "./access";
import { ACTION_DESCRIBERS } from "./actions";
import { explainConditions, explainFilter, readsScores } from "./clauses";

const actor = {} as WorkspaceSearchActor;
const context: ConditionContext = {
  workspaceId: "w",
  candidate: { location: "", tagLabels: ["vip"] },
  application: { currentStageId: "stage-1" },
  job: null,
  ai: { score: 40 },
  trigger: {},
};
const leaf = (kind: string, path: string, op: string, value: unknown) =>
  ({ type: "leaf", field: { kind, path }, op, value }) as Conditions[number];

describe("clause explanations", () => {
  it("separates no, empty, a missing field and a missing record", async () => {
    const { matched, clauses } = await explainConditions(
      actor,
      [
        leaf("application", "currentStageId", "eq", "stage-1"),
        leaf("candidate", "location", "eq", "Porto"),
        leaf("candidate", "shoeSize", "eq", 42),
        leaf("job", "title", "eq", "Designer"),
        leaf("candidate", "tags", "includes", "vip"),
      ],
      context,
      { hideScores: false },
    );
    expect(matched).toBe(false);
    expect(clauses.map((clause) => clause.kind === "leaf" && [clause.found.state, clause.result])).toEqual([
      ["value", "yes"],
      ["empty", "no"],
      ["missing_field", "no"],
      ["no_record", "no"],
      ["missing_field", "no"],
    ]);
    expect(clauses[0]).toMatchObject({ expected: "Interview", found: { text: "Interview" } });
  });

  it("hides a score and every group that would give it away", async () => {
    const tree: Conditions = [{ type: "not", child: leaf("ai", "score", "gte", 50) }];
    expect(readsScores(tree)).toBe(true);
    const { clauses } = await explainConditions(actor, tree, context, { hideScores: true });
    expect(clauses).toMatchObject([{ kind: "not", result: "hidden", child: { result: "hidden", found: { state: "hidden" } } }]);
    expect(JSON.stringify(clauses)).not.toContain("40");
  });

  it("marks a value an earlier step of the test set", async () => {
    const { clauses } = await explainConditions(actor, [leaf("candidate", "tagLabels", "includes", "vip")], context, {
      hideScores: false,
      simulated: new Set(["candidate.tagLabels"]),
    });
    expect(clauses[0]).toMatchObject({ found: { state: "value", text: "vip", simulated: true } });
  });

  it("explains each trigger filter and ignores the settings stored beside them", async () => {
    const result = await explainFilter(actor, { jobId: "job-1", runAgain: "once", toStageName: "" }, { jobId: "job-2" });
    expect(result).toEqual({
      matched: false,
      clauses: [{ key: "jobId", expected: "job-1", found: { state: "value", text: "job-2" }, result: "no" }],
    });
  });
});

describe("what a blinded viewer is shown of a payload", () => {
  it("drops scores at any depth", () => {
    expect(withoutScores({ score: 1, evaluation: { recommendation: "yes", id: "e" }, list: [{ rating: 2, name: "n" }] })).toEqual({
      evaluation: { id: "e" },
      list: [{ name: "n" }],
    });
  });
});

describe("action explanations", () => {
  it("say something for every action of the catalogue", () => {
    const missing = CATALOG.actions.filter((action) => action.available && !ACTION_DESCRIBERS[action.type]);
    expect(missing.map((action) => action.type)).toEqual([]);
  });
});
