import { describe, expect, it } from "vitest";

import { EVALUATION_MODES, thresholdsForMode } from "./mode";
import {
  projectScore,
  readVerdictStatus,
  VERDICT_STATUSES,
  type ProjectionCriterion,
  type Recommendation,
  type VerdictStatus,
} from "./projection";

type Row = [VerdictStatus, Partial<ProjectionCriterion>?];

function project(rows: Row[], mode?: (typeof EVALUATION_MODES)[number]) {
  return projectScore(
    rows.map(([, c], i) => ({ key: `k${i}`, importance: "preferred" as const, weight: 50, ...c })),
    rows.map(([status], i) => ({ key: `k${i}`, status })),
    mode,
  );
}

const must = { importance: "required" as const };
const gate = { excluded: true, importance: "required" as const };
const knockout = { importance: "required" as const, isKnockout: true };

describe("projectScore", () => {
  it.each<[string, Row[], number | null, Recommendation, number, boolean]>([
    ["all met", [["met"], ["met"]], 100, "strong_yes", 100, false],
    ["partial counts half", [["met"], ["partial"]], 75, "yes", 100, false],
    ["all not met", [["not_met"], ["not_met"]], 0, "no", 100, false],
    ["all insufficient", [["insufficient_evidence"], ["insufficient_evidence"]], null, "needs_information", 0, true],
    ["all not applicable", [["not_applicable"], ["not_applicable"]], null, "needs_information", 0, true],
    ["no criteria", [], null, "needs_information", 0, true],
    ["not applicable leaves score and coverage", [["met"], ["not_applicable"]], 100, "strong_yes", 100, false],
    ["insufficient leaves the score, lowers coverage", [["met"], ["insufficient_evidence"]], 100, "strong_yes", 50, true],
    ["below the floor", [["met"], ["insufficient_evidence"], ["insufficient_evidence"]], null, "needs_information", 33, true],
    ["just under the floor", [["met", { weight: 49 }], ["insufficient_evidence", { weight: 51 }]], null, "needs_information", 49, true],
    ["only must-haves, all met", [["met", must], ["met", must]], 100, "strong_yes", 100, false],
    ["only must-haves, one failed", [["met", must], ["not_met", must]], 50, "no", 100, true],
    ["only must-haves, one unanswered", [["met", must], ["insufficient_evidence", must]], 100, "needs_information", 50, true],
    ["unanswered must-have beats a low score", [["not_met"], ["not_met"], ["insufficient_evidence", must]], 0, "needs_information", 67, true],
    ["proven failure beats an unanswered must-have", [["not_met", must], ["insufficient_evidence", must]], 0, "no", 50, true],
    ["partial must-have is not a strong yes", [["partial", must], ["met", { weight: 100 }], ["met", { weight: 100 }]], 90, "yes", 100, false],
    ["partial knockout caps at maybe", [["partial", knockout], ["met", { weight: 200 }]], 90, "maybe", 100, false],
    ["disqualifier found", [["met"], ["met", gate]], 100, "no", 100, true],
    ["disqualifier partly", [["met"], ["partial", gate]], 100, "strong_yes", 100, true],
    ["disqualifier not found adds nothing", [["partial"], ["insufficient_evidence", gate]], 50, "maybe", 100, false],
    ["disqualifier disproved adds nothing", [["partial"], ["not_met", gate]], 50, "maybe", 100, false],
    ["only a disqualifier", [["insufficient_evidence", gate]], null, "needs_information", 0, true],
    ["only a disqualifier, found", [["met", gate]], null, "no", 0, true],
    ["zero weights everywhere", [["met", { weight: 0 }], ["met", { weight: 0 }]], null, "needs_information", 0, true],
    ["a zero weight does not count", [["met"], ["not_met", { weight: 0 }]], 100, "strong_yes", 100, false],
    ["a zero weight must-have still gates", [["met"], ["not_met", { ...must, weight: 0 }]], 100, "no", 100, true],
    ["rounds half up", [["met", { weight: 1 }], ["not_met", { weight: 7 }]], 13, "no", 100, false],
    ["rounds down", [["met", { weight: 1 }], ["not_met", { weight: 2 }]], 33, "no", 100, false],
  ])("%s", (_name, rows, score, recommendation, coverage, review) => {
    expect(project(rows)).toEqual({ score, recommendation, coverage, requiresHumanReview: review });
  });

  it("reads a missing verdict as insufficient evidence", () => {
    expect(projectScore([{ key: "a", importance: "required", weight: 50 }], [])).toMatchObject({
      score: null,
      recommendation: "needs_information",
    });
  });

  it("applies the tiers of the evaluation mode", () => {
    const rows: Row[] = [["met"], ["met"], ["met"], ["not_met"]];
    expect(project(rows, "relaxed").recommendation).toBe("yes");
    expect(project(rows, "balanced").recommendation).toBe("yes");
    expect(project(rows, "strict").recommendation).toBe("maybe");
  });

  it("reads rows written before verdicts had five statuses", () => {
    expect(["unknown", "not_demonstrated", "partially_met", "met", "not_met", null].map(readVerdictStatus)).toEqual([
      "insufficient_evidence",
      "insufficient_evidence",
      "partial",
      "met",
      "not_met",
      "insufficient_evidence",
    ]);
  });

  /** Every combination of verdicts over a representative set of criteria, in every mode. */
  const shapes: Array<Partial<ProjectionCriterion>> = [{ weight: 25 }, { weight: 75 }, must, knockout, gate];
  const combinations = shapes.reduce<VerdictStatus[][]>(
    (all) => all.flatMap((head) => VERDICT_STATUSES.map((status) => [...head, status])),
    [[]],
  );
  const rank: Partial<Record<Recommendation, number>> = { no: 0, maybe: 1, yes: 2, strong_yes: 3 };

  it.each(EVALUATION_MODES)("never penalises newly found information beyond its verdict (%s)", (mode) => {
    const run = (statuses: VerdictStatus[]) => project(statuses.map((s, i) => [s, shapes[i]] as Row), mode);
    const failures: string[] = [];
    for (const statuses of combinations) {
      const before = run(statuses);
      statuses.forEach((status, index) => {
        if (status !== "insufficient_evidence") return;
        const after = run(statuses.map((s, i) => (i === index ? "met" : s)));
        // Finding the disqualifier is the one `met` that counts against.
        if (shapes[index] === gate) return;
        const lost =
          after.coverage < before.coverage ||
          (before.score !== null && (after.score === null || after.score < before.score)) ||
          (rank[before.recommendation] !== undefined &&
            (rank[after.recommendation] ?? -1) < rank[before.recommendation]!);
        if (lost) failures.push(`${statuses.join(",")} @${index}`);
      });
    }
    expect(failures).toEqual([]);
  });

  it.each(EVALUATION_MODES)("missing information never changes the score or fails anyone (%s)", (mode) => {
    const run = (statuses: VerdictStatus[]) => project(statuses.map((s, i) => [s, shapes[i]] as Row), mode);
    for (const statuses of combinations) {
      const result = run(statuses);
      const unknownAsAbsent = run(statuses.map((s) => (s === "insufficient_evidence" ? "not_applicable" : s)));
      if (result.score !== null) expect(result.score).toBe(unknownAsAbsent.score);
      if (result.recommendation === "no") expect(unknownAsAbsent.recommendation).toBe("no");
      expect(result.score === null || (result.score >= 0 && result.score <= 100)).toBe(true);
      if (result.coverage < thresholdsForMode(mode).humanReviewCoverageFloor) {
        expect(result.requiresHumanReview).toBe(true);
      }
    }
  });
});
