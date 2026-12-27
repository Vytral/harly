import { describe, expect, it } from "vitest";

import { criteriaListSchema } from "../rubric-schema";
import { aliasesOf, blankItem, toInput, toItem, weightShares } from "./model";

describe("criteria editor model", () => {
  it("shares the score by weight, leaving disqualifiers out", () => {
    const a = { ...blankItem(), weight: 75 };
    const b = { ...blankItem(), weight: 25 };
    const gate = { ...blankItem(), excluded: true, weight: 100 };
    const shares = weightShares([a, b, gate]);
    expect([shares.get(a.uid), shares.get(b.uid), shares.get(gate.uid)]).toEqual([75, 25, 0]);
  });

  it("sends what the server accepts, with no key for a new criterion", () => {
    const item = {
      ...blankItem(),
      label: "  TypeScript ",
      aliasText: "TS, , TS, typescript",
      isKnockout: true,
      minimumValue: 3,
      anchors: { "4": " ", "1": "none" },
    };
    const input = toInput(item);
    expect(input).toMatchObject({
      label: "TypeScript",
      aliases: ["TS", "typescript"],
      // Not a must-have, and a skill has no minimum.
      isKnockout: false,
      minimumValue: null,
      anchors: { "1": "none" },
    });
    expect(input).not.toHaveProperty("key");
    expect(criteriaListSchema.safeParse([input]).success).toBe(true);
    expect(aliasesOf("a".repeat(100))[0]).toHaveLength(80);
  });

  it("round-trips a stored criterion without changing it", () => {
    const stored = criteriaListSchema.parse([
      { key: "go", label: "Go", type: "experience_years", importance: "required", weight: 60, aliases: ["Golang"], minimumValue: 2, isPrivate: true, description: "Services" },
    ])[0]!;
    const item = toItem({ ...stored, description: "Services", isPrivate: true, assessedIn: "both", anchors: null, questionKey: null, minimumValue: 2 });
    expect(toInput(item)).toMatchObject(stored);
  });
});
