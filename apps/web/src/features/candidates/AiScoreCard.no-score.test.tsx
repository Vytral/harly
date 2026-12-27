import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/features/evaluations/review-actions", () => ({ submitReviewAction: vi.fn() }));
vi.mock("@/features/candidates/ai-actions", () => ({
  generateAiEvaluationAction: vi.fn(),
  bulkGenerateAiEvaluationsForJobAction: vi.fn(),
}));

import { AiScoreCard } from "./AiScoreCard";
import { JobCandidateRanking } from "@/features/pipeline/JobCandidateRanking";
import messages from "../../../messages/en.json";

const render = (element: React.ReactElement) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      {element}
    </NextIntlClientProvider>,
  );

describe("an evaluation without a score", () => {
  it("says so on the card, draws no number and shows the verdicts", () => {
    const html = render(
      createElement(AiScoreCard, {
        applications: [{ id: "a", jobTitle: "Backend Engineer" }],
        aiConfigured: false,
        evaluations: [
          {
            id: "e",
            applicationId: "a",
            source: "rules",
            engineVersion: "rules-v6:balanced",
            rubricVersion: "job-rubric-v1",
            evidenceCoverage: 0,
            evidenceCoverageBasis: "published_criteria_weight",
            reviewedAt: null,
            reviewedByName: null,
            reviewedScore: null,
            reviewedEvidenceCoverage: null,
            confidence: 0,
            requiresHumanReview: true,
            provider: "harly",
            modelId: "rules-v6",
            score: null,
            recommendation: "needs_information",
            summary: "There is not enough information to score.",
            strengths: [],
            gaps: [],
            criteria: [
              { label: "Licence", score: null, evidence: null, status: "insufficient_evidence" },
              { label: "Competitor", score: null, evidence: null, status: "not_applicable", disqualifier: true },
            ],
            usedResume: true,
            updatedAt: "2026-01-15T00:00:00.000Z",
            impactHighlights: [],
          },
        ],
      }),
    );
    for (const text of ["Needs information", "No score", "Evidence for 0", "Not enough evidence", "Does not apply", "Disqualifier"]) {
      expect(html).toContain(text);
    }
    expect(html).not.toMatch(/>0</);
  });

  it("counts as rated, so the ranking does not offer to rate it again", () => {
    const html = render(
      createElement(JobCandidateRanking, {
        jobId: "j",
        jobTitle: "Backend Engineer",
        aiConfigured: true,
        stages: [],
        applications: [
          {
            id: "a",
            status: "active",
            aiScore: null,
            aiRecommendation: "needs_information",
            evaluationSource: "ai",
          } as never,
        ],
      }),
    );
    expect(html).toContain("All 1 active applicant rated");
  });
});
