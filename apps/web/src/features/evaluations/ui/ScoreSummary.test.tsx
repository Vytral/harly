import { describe, expect, it } from "vitest";

import { render } from "@/components/ui/render-for-test";
import { VERDICT_STATUSES } from "@/lib/evaluation/projection";
import { UNREVIEWED } from "@/lib/evaluation/score-facts";

import { CompactScore, ScoreSummary } from "./ScoreSummary";
import { VERDICT_META, VerdictBadge } from "./VerdictBadge";

const facts = {
  ...UNREVIEWED,
  score: 82,
  evidenceCoverage: 64,
  evidenceCoverageBasis: "published_criteria_weight" as const,
};
const text = (html: string) => html.replace(/<[^>]+>/g, "|").replaceAll("\u00a0", " ");

describe("score and evidence coverage", () => {
  it("names both, apart from each other", () => {
    const html = text(render(<ScoreSummary facts={facts} />));
    expect(html).toContain("|Score 82 of 100|");
    expect(html).toContain("|Evidence for 64 % of the criteria weight|");
  });

  it("says why there is no score and what is missing", () => {
    const html = text(
      render(<ScoreSummary facts={{ ...facts, score: null, evidenceCoverage: 30 }} missing={["Java", "Go"]} />),
    );
    expect(html).toContain("No score");
    expect(html).toContain("Evidence for 30 % of the criteria weight");
    expect(html).toContain("at least 50 %");
    expect(html).toContain("Without evidence: Java, Go");
  });

  it("shows a reviewed score beside the original, with who and when", () => {
    const html = text(
      render(
        <ScoreSummary
          facts={{
            ...facts,
            reviewedAt: "2026-01-13T10:00:00.000Z",
            reviewedByName: "Ana Sample",
            reviewedScore: 90,
            reviewedEvidenceCoverage: 80,
          }}
        />,
      ),
    );
    expect(html).toContain("Score 82 of 100");
    expect(html).toContain("Reviewed score 90 of 100");
    expect(html).toContain("Reviewed by Ana Sample on Jan 13, 2026");
  });

  it("is a full sentence to a screen reader in dense places, in German too", () => {
    const html = render(<CompactScore facts={facts} />);
    expect(text(html)).toContain("Score 82 of 100. Evidence for 64 % of the criteria weight");
    expect(html).not.toMatch(/>64\s*%</);
    expect(text(render(<CompactScore facts={facts} />, "de"))).toContain(
      "Bewertung 82 von 100. Belege für 64 % des Kriteriengewichts",
    );
  });
});

describe("verdicts", () => {
  it("differ by words, icon and border, not colour", () => {
    const html = VERDICT_STATUSES.map((status) => render(<VerdictBadge status={status} />));
    expect(new Set(html.map((item) => item.replace(/<[^>]+>/g, ""))).size).toBe(5);
    expect(new Set(html.map((item) => item.match(/<svg[^>]*>(.*)<\/svg>/)![1])).size).toBe(5);
    const borders = VERDICT_STATUSES.map((status) =>
      VERDICT_META[status].className.match(/border-(solid|double|dashed|dotted)( border-\d)?/)![0],
    );
    expect(new Set(borders).size).toBe(5);
  });
});
