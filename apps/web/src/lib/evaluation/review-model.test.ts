import { describe, expect, it } from "vitest";

import { criterionChanged, latestReviews, orderCriteria, projectReviewed } from "./review-model";
import { coverageFields, coverageOfCriteria, describeCoverage } from "./score-facts";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
const criteria = [
  { key: "a", status: "met", weight: 50, importance: "required" as const },
  { key: "b", status: "insufficient_evidence", weight: 50, importance: "preferred" as const },
];

describe("human review", () => {
  it("takes the latest review of each criterion, whatever the order", () => {
    const reviews = [
      { criterionKey: "b", createdAt: at(2), toStatus: "partial" as const },
      { criterionKey: "b", createdAt: at(1), toStatus: "met" as const },
    ];
    expect(latestReviews(reviews).get("b")!.toStatus).toBe("partial");
    expect(projectReviewed(criteria, reviews)).toMatchObject({ score: 75, coverage: 100 });
    expect(projectReviewed(criteria, [])).toMatchObject({ score: 100, coverage: 50 });
  });

  it("keeps a finding and a gap apart in the order", () => {
    const rows = (["insufficient_evidence", "met", "not_met", "not_applicable", "partial"] as const).map(
      (status) => ({ status, required: true, disqualifier: false }),
    );
    expect(orderCriteria(rows)[0]!.criteria.map((row) => row.status)).toEqual([
      "not_met",
      "partial",
      "met",
      "insufficient_evidence",
      "not_applicable",
    ]);
  });

  it("asks to check again only when the meaning of a criterion changed", () => {
    const base = { label: "Java", type: "skill", description: null, minimumValue: null, excluded: false };
    expect(criterionChanged(base, { ...base, description: "" })).toBe(false);
    expect(criterionChanged(base, { ...base, description: "Five years" })).toBe(true);
    expect(criterionChanged(base, { ...base, type: "language" })).toBe(true);
  });
});

describe("evidence coverage", () => {
  it("never calls a share of quotes a share of criteria weight", () => {
    const legacy = coverageOfCriteria("ai", 100, [{ evidence: "x" }, { evidence: null }]);
    expect(legacy).toEqual({ evidenceCoverage: 50, evidenceCoverageBasis: "criteria_with_quotes" });
    expect(describeCoverage(legacy)).not.toContain("weight");
    expect(coverageOfCriteria("ai", 40, [{ key: "a" }])).toEqual({
      evidenceCoverage: 40,
      evidenceCoverageBasis: "published_criteria_weight",
    });
    expect(coverageOfCriteria("rules", 30, [{ label: "a" }])).toMatchObject({
      evidenceCoverageBasis: "job_criteria_weight",
    });
    expect(coverageOfCriteria("ai", null, [])).toEqual({ evidenceCoverage: null, evidenceCoverageBasis: null });
  });

  it("adds the reviewed values only once someone reviewed", () => {
    expect(coverageFields({ evidenceCoverage: 64 })).toEqual({
      evidenceCoverage: 64,
      evidenceCoverageBasis: null,
    });
    expect(
      coverageFields({ reviewedAt: at(0).toISOString(), reviewedScore: null, reviewedEvidenceCoverage: 30 }),
    ).toMatchObject({ reviewed: { score: null, evidenceCoverage: 30 } });
  });
});
