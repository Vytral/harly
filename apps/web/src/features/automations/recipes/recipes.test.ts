import { describe, expect, it } from "vitest";

import { validateGraph } from "../definition/validate";
import { parseAutomationFile } from "../portability/format";
import { validateGraphForPublish } from "../publish-validation";
import { getAutomationTool } from "../registry";
import { buildRecipe } from "./build";
import { RECIPES, unanswered, type Answers } from "./catalog";

/** Answers that fill every question of any recipe. */
const FULL: Answers = {
  jobId: "job",
  stageKind: "interview",
  days: 2,
  who: "members",
  members: ["a", "b"],
  pool: "members",
  interviewTypeId: "type",
  assigneeId: "a",
};

describe("recipes", () => {
  it.each(RECIPES.map((recipe) => [recipe.id, recipe] as const))("%s is a complete automation file", (_id, recipe) => {
    expect(unanswered(recipe, FULL)).toEqual([]);
    const { file, mapping } = buildRecipe(recipe, FULL, (key) => key);
    const parsed = parseAutomationFile(JSON.stringify(file));
    expect(validateGraph(parsed.graph)).toEqual([]);
    // Every record is chosen by the person, none is guessed.
    expect(Object.keys(mapping).sort()).toEqual(file.refs.map((ref) => ref.ref).sort());
  });

  it.each(RECIPES.map((recipe) => [recipe.id, recipe] as const))("%s passes publish validation", (_id, recipe) => {
    const uuid = "00000000-0000-4000-8000-000000000001";
    const graph = buildRecipe(recipe, FULL, (key) => key).file.graph;
    const filled = JSON.parse(JSON.stringify(graph).replace(/\$ref:\d+/g, uuid));
    expect(validateGraphForPublish({ name: "Recipe", graph: filled }, (type) => getAutomationTool(type, 1))).toEqual([]);
  });

  it("says which answer is still missing", () => {
    const byId = (id: string) => RECIPES.find((recipe) => recipe.id === id)!;
    expect(unanswered(byId("schedulingLink"), {})).toEqual(["interviewTypeId"]);
    expect(unanswered(byId("hireNotice"), { who: "members", members: [] })).toEqual(["who"]);
    expect(unanswered(byId("idleApplications"), { who: "owner", days: 0 })).toEqual(["days"]);
  });

  it("marks every recipe that writes to the candidate", () => {
    for (const recipe of RECIPES) {
      const node = buildRecipe(recipe, FULL, (key) => key).file.graph.nodes[1]!;
      const tool = node.type === "action" ? getAutomationTool(node.actionType, 1)! : undefined;
      // Chat is held with a rejection too, but it reaches only the team.
      const writes = Boolean(tool?.candidateVisible) && node.type === "action" && node.actionType !== "send_slack";
      expect(Boolean(recipe.candidateFacing), recipe.id).toBe(writes);
    }
  });
});
