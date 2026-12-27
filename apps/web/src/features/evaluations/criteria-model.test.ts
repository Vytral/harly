import { describe, expect, it } from "vitest";

import { buildStructuredCriteria } from "@/lib/evaluation/criteria-builder";
import { toDraftCriteria } from "@/lib/evaluation/criteria-builder";
import { diffCriteria } from "@/lib/evaluation/criteria-diff";
import type { RulesInput } from "@/lib/evaluation/rules";

import { criteriaListSchema, toEffectiveCriteria } from "./rubric-schema";

const base = { label: "TypeScript", type: "skill", importance: "preferred", weight: 50, aliases: [] };

describe("criteria model", () => {
  it("keeps given keys and derives unique ones from labels", () => {
    const parsed = criteriaListSchema.parse([{ ...base, label: "C++" }, { ...base, label: "C++" }, { ...base, key: "cplusplus-2" }]);
    expect(toEffectiveCriteria(parsed).map((item) => item.key)).toEqual(["cplusplus", "cplusplus-3", "cplusplus-2"]);
  });

  it("rejects duplicate keys, unknown fields, unknown types and too many criteria", () => {
    const bad = [
      [{ ...base, key: "a" }, { ...base, key: "A" }],
      [{ ...base, script: "x" }],
      [{ ...base, type: "vibes" }],
      Array.from({ length: 31 }, () => base),
      [{ ...base, description: "x".repeat(1001) }],
      [{ ...base, anchors: { "5": "no" } }],
      [],
    ];
    for (const input of bad) expect(criteriaListSchema.safeParse(input).success).toBe(false);
  });

  it("turns the implicit criteria into a draft the editor accepts", () => {
    const implicit = buildStructuredCriteria({
      job: {
        title: "Software Engineer",
        description: "",
        requirements: "5+ years Node.js required",
        experienceLevel: "senior",
        education: "Bachelor's degree",
        keywords: ["Node.js", "C#", "Diseño"],
      },
    } as RulesInput);
    const draft = criteriaListSchema.parse(toDraftCriteria(implicit));
    expect(draft).toHaveLength(implicit.length);
    expect(draft.map((item) => item.label)).toEqual(implicit.map((item) => item.label));
    expect(draft.find((item) => item.label === "Node.js")).toMatchObject({ importance: "required", minimumValue: 5 });
    expect(draft.find((item) => item.type === "education")).toMatchObject({ minimumEducationLevelRank: 3 });
    expect(draft.every((item) => !item.isKnockout && !item.excluded)).toBe(true);
  });

  it("reports added, removed, changed and must-have differences", () => {
    const item = (key: string, extra: object = {}) => ({
      key,
      label: key,
      importance: "preferred",
      isKnockout: false,
      excluded: false,
      position: 0,
      ...extra,
    });
    const diff = diffCriteria(
      [item("kept"), item("gone", { importance: "required" }), item("edited")],
      [item("kept", { position: 3 }), item("edited", { importance: "required" }), item("new")],
    );
    expect(diff.added.map((c) => c.key)).toEqual(["new"]);
    expect(diff.removed.map((c) => c.key)).toEqual(["gone"]);
    expect(diff.changed.map((c) => [c.key, c.fields])).toEqual([["edited", ["importance"]]]);
    expect(diff.mustHaveChanged).toEqual(["gone", "edited"]);
  });
});
