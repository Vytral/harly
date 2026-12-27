import { describe, expect, it } from "vitest";

import { coverage, itemsForType, kitInputSchema, type KitItem } from "./model";

const TECH = "11111111-1111-4111-8111-111111111111";
const CULTURE = "22222222-2222-4222-8222-222222222222";
const item = (criterionKey: string, interviewTypeIds: string[] = []): KitItem => ({
  criterionKey,
  interviewTypeIds,
  rubricId: "r",
  questions: [],
  minutes: null,
});

describe("interview kit model", () => {
  const items = [item("sql"), item("react", [TECH]), item("values", [CULTURE])];

  it("narrows items to the interview type, and keeps all when it is unknown", () => {
    expect(itemsForType(items, TECH).map((i) => i.criterionKey)).toEqual(["sql", "react"]);
    expect(itemsForType(items, null)).toHaveLength(3);
  });

  it("shows what no interview covers, including items of removed types only", () => {
    const result = coverage(
      [
        { key: "sql", label: "SQL" },
        { key: "values", label: "Values" },
        { key: "german", label: "German" },
      ],
      [{ stageId: null, items }],
      new Set([TECH]),
    );
    expect(result.map((row) => [row.key, row.places.length])).toEqual([
      ["sql", 1],
      ["values", 0],
      ["german", 0],
    ]);
  });

  it("refuses the same criterion twice", () => {
    const entry = { criterionKey: "sql", questions: [] };
    expect(
      kitInputSchema.safeParse({ stageId: null, intro: "", items: [entry, entry], expectedUpdatedAt: null })
        .success,
    ).toBe(false);
  });
});
